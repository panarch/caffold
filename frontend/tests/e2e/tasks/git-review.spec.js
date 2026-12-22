import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { repositoryPath } from "../../repository-paths.mjs";
import {
  actionHintBadgePresentation,
  actionHintDialog,
  activateActionHint,
  activateActionHintIntoPopover,
  badgeAtRowEndMiddle,
  enterActionHints,
  popoverActionHintDialog,
  waitForActionHintTarget,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { importPageModule } from "../support/page-modules.js";
import { pngBytes } from "../support/png-fixture.js";
import { focusLook, pointerHovers } from "../support/focus-look.js";
import {
  activeTaskProjection,
  activeWatchSubscriptionId,
  captureReviewScreenshot,
  canonicalTaskState,
  installEventSourceMock,
  isWatchSubscriptionClosed,
  mockAgentModels,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

const THREAD_ID = "thread_task_git_review";
const ROOT_PATH = "src";
const GIT_WATCH_REGISTRY_KEY = "__taskGitWatchSources";
const FIXTURE_HOME = repositoryPath("frontend/tests/e2e/fixtures/home");
const COMMIT = {
  sha: "abcdef1234567890abcdef1234567890abcdef12",
  shortSha: "abcdef1",
  subject: "Keep Git inside Task Detail",
  body: "",
  authorName: "Caffold",
  authorEmail: "caffold@example.test",
  authorTimeMs: 1_785_700_000_000,
};
const FETCH_FAILURES = [
  {
    name: "remote-not-found",
    status: 400,
    code: "git_remote_not_found",
    message: "no Git fetch remote is configured for: src",
  },
  {
    name: "remote-ambiguous",
    status: 409,
    code: "git_remote_ambiguous",
    message: "multiple Git fetch remotes are configured for: src",
  },
  {
    name: "remote-head-unavailable",
    status: 502,
    code: "git_remote_head_unavailable",
    message: "the default branch is unavailable for Git remote: origin",
  },
  {
    name: "fetch-failed",
    status: 502,
    code: "git_fetch_failed",
    message: "Git fetch failed for origin/main",
  },
  {
    name: "relationship-unavailable",
    status: 400,
    code: "git_command_failed",
    message: "git command failed while trying to compare the fetched branch: src",
  },
];

function taskRecord(
  taskId = THREAD_ID,
  { rootPath = ROOT_PATH, branch = "feature/review" } = {},
) {
  return {
    id: taskId,
    taskId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: `Task Git ${taskId}`,
    preview: "Task-owned Git review",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: {
      rootPath,
      branch,
      headSha: COMMIT.sha,
      relativeCwd: "",
      linked: true,
    },
    createdMs: 1_785_700_000_000,
    updatedMs: 1_785_700_000_000,
    recencyMs: 1_785_700_000_000,
    lastEventSummary: "Task-owned Git review",
  };
}

async function installTaskGitFixture(
  page,
  tasks = [taskRecord()],
  {
    rootPath = ROOT_PATH,
    branch = "feature/review",
    commitBody = "",
    largeCommit = false,
    largeCompare = false,
    largeLog = false,
    longDiff = false,
    mockFetch = true,
    mockGit = true,
    logTotalPages = 1,
  } = {},
) {
  await installEventSourceMock(page, {
    registryKey: GIT_WATCH_REGISTRY_KEY,
    bootstrapFunctionKey: "__taskGitDetailBootstrap",
  });
  await mockAgentModels(page);

  const repository = { rootPath, branch, dirty: false };
  const compareFiles = [
    { path: "src/alpha.rs", repoRelativePath: "alpha.rs", status: "A" },
    { path: "src/example.rs", repoRelativePath: "example.rs", status: "M" },
    {
      path: "src/nested/module.rs",
      repoRelativePath: "nested/module.rs",
      status: "M",
    },
    ...(largeCompare
      ? Array.from({ length: 80 }, (_, index) => ({
          path: `src/generated/compare-${`${index + 1}`.padStart(3, "0")}.rs`,
          repoRelativePath: `generated/compare-${`${index + 1}`.padStart(3, "0")}.rs`,
          status: "M",
        }))
      : []),
  ];
  const counts = {
    repository,
    compareFiles,
    refs: 0,
    compare: 0,
    compareDiff: 0,
    fetch: 0,
    fetchBranch: "main",
    fetchCompleted: 0,
    fetchError: null,
    fetchWait: null,
    log: 0,
    commit: 0,
  };
  const compareDiff = longDiff
    ? [
        "@@ -1,80 +1,80 @@",
        ...Array.from({ length: 80 }, (_, index) => [
          `-old compare ${index + 1}`,
          `+new compare ${index + 1}`,
        ]).flat(),
      ].join("\n")
    : "@@ -1 +1 @@\n-old compare\n+new compare";
  const fixtureCommit = { ...COMMIT, body: commitBody };
  const logCommits = [
    fixtureCommit,
    ...(largeLog
      ? Array.from({ length: 80 }, (_, index) => ({
          ...COMMIT,
          sha: `${index + 1}`.padStart(40, "0"),
          shortSha: `${index + 1}`.padStart(7, "0"),
          subject: `Scrollable commit ${index + 1}`,
          body: "",
          authorTimeMs: COMMIT.authorTimeMs - (index + 1) * 60_000,
        }))
      : []),
  ];
  const commitFiles = [
    { path: "src/alpha.rs", repoRelativePath: "alpha.rs", status: "A" },
    { path: "src/example.rs", repoRelativePath: "example.rs", status: "M" },
    {
      path: "src/nested/module.rs",
      repoRelativePath: "nested/module.rs",
      status: "M",
    },
    ...(largeCommit
      ? Array.from({ length: 80 }, (_, index) => ({
          path: `src/generated/commit-${`${index + 1}`.padStart(3, "0")}.rs`,
          repoRelativePath: `generated/commit-${`${index + 1}`.padStart(3, "0")}.rs`,
          status: "M",
        }))
      : []),
  ];

  await page.exposeFunction("__taskGitDetailBootstrap", (taskId) => {
    const task = tasks.find((candidate) => candidate.taskId === taskId);
    return task
      ? {
          taskId,
          syncState: "ready",
          revision: 1,
          eventRevision: 1,
          task,
          events: [],
          eventsPage: { nextCursor: null },
          pendingApprovals: [],
          eventsRange: { from: null, to: null },
          historyLoading: false,
          permissionMode: null,
          model: null,
          reasoningEffort: null,
        }
      : null;
  });

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection(tasks) }),
  );
  for (const task of tasks) {
    await page.route(new RegExp(`/api/tasks/${task.taskId}(?:\\?|$)`), (route) =>
      route.fulfill({
        json: {
          taskId: task.taskId,
          syncState: "ready",
          revision: 1,
          eventRevision: 1,
          task,
          events: [],
          eventsPage: { nextCursor: null },
          pendingApprovals: [],
          eventsRange: { from: null, to: null },
          historyLoading: false,
          permissionMode: null,
          model: null,
          reasoningEffort: null,
        },
      }),
    );
  }
  if (!mockGit) {
    return counts;
  }

  await page.route(/\/api\/git\/refs(?:\?|$)/, (route) => {
    counts.refs += 1;
    return route.fulfill({
      json: {
        repository,
        refs: [
          { name: "main", kind: "local" },
          { name: "feature/review", kind: "local" },
          { name: "origin/main", kind: "remote" },
        ],
        currentRef: "feature/review",
        defaultBaseRef: "origin/main",
        defaultHeadRef: "feature/review",
      },
    });
  });
  await page.route(/\/api\/git\/compare(?:\?|$)/, (route) => {
    counts.compare += 1;
    const url = new URL(route.request().url());
    return route.fulfill({
      json: {
        repository,
        baseRef: url.searchParams.get("base") || "origin/main",
        headRef: url.searchParams.get("head") || "feature/review",
        additions: 2,
        deletions: 1,
        files: compareFiles,
      },
    });
  });
  await page.route(/\/api\/git\/compare-diff(?:\?|$)/, (route) => {
    counts.compareDiff += 1;
    const url = new URL(route.request().url());
    expect(url.searchParams.get("path")).toBe(rootPath);
    expect(url.searchParams.get("file")).toBe("src/example.rs");
    return route.fulfill({
      json: {
        repository,
        path: "src/example.rs",
        repoRelativePath: "example.rs",
        kind: "origin/main...feature/review",
        additions: 1,
        deletions: 1,
        diff: compareDiff,
      },
    });
  });
  await page.route(/\/api\/git\/log(?:\?|$)/, (route) => {
    counts.log += 1;
    const requestedPage = Number.parseInt(
      new URL(route.request().url()).searchParams.get("page") ?? "1",
      10,
    );
    return route.fulfill({
      json: {
        repository,
        commits: logCommits,
        page: requestedPage,
        perPage: 50,
        totalCommits: largeLog ? logCommits.length : logTotalPages,
        totalPages: logTotalPages,
        hasPrevious: requestedPage > 1,
        hasNext: requestedPage < logTotalPages,
      },
    });
  });
  if (mockFetch) {
    await page.route(/\/api\/git\/fetch(?:\?|$)/, async (route) => {
      counts.fetch += 1;
      expect(route.request().method()).toBe("POST");
      expect(route.request().postDataJSON()).toEqual({ path: rootPath });
      if (counts.fetchWait) {
        await counts.fetchWait;
      }
      if (counts.fetchError) {
        const error = typeof counts.fetchError === "string"
          ? { status: 502, code: "git_fetch_failed", message: counts.fetchError }
          : counts.fetchError;
        await route.fulfill({
          status: error.status,
          json: { error: { code: error.code, message: error.message } },
        });
        counts.fetchCompleted += 1;
        return;
      }
      await route.fulfill({
        json: {
          repository,
          remote: "origin",
          branch: counts.fetchBranch,
          reference: `origin/${counts.fetchBranch}`,
          ahead: 3,
          behind: 2,
        },
      });
      counts.fetchCompleted += 1;
    });
  }
  await page.route(/\/api\/git\/commit(?:\?|$)/, (route) => {
    counts.commit += 1;
    return route.fulfill({
      json: {
        repository,
        commit: fixtureCommit,
        additions: 2,
        deletions: 1,
        files: commitFiles,
      },
    });
  });
  await page.route(/\/api\/git\/commit-diff(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get("path")).toBe(rootPath);
    expect(url.searchParams.get("file")).toBe("src/example.rs");
    return route.fulfill({
      json: {
        repository,
        sha: COMMIT.sha,
        path: "src/example.rs",
        repoRelativePath: "example.rs",
        status: "M",
        kind: COMMIT.shortSha,
        additions: 1,
        deletions: 1,
        diff: longDiff
          ? compareDiff.replaceAll("compare", "commit")
          : "@@ -1 +1 @@\n-old commit\n+new commit",
      },
    });
  });

  return counts;
}

async function chooseGitTool(page, name) {
  const detailHeader = page.locator(".detail-layout-summary");
  const popover = detailHeader.locator(
    "caffold-task-detail-git > .task-git-popover",
  );
  await detailHeader.getByRole("button", { name: "Open Git and GitHub" }).click();
  await expect(popover).toBeVisible();
  await popover.getByRole("button", { name, exact: true }).click();
  await expect(popover).toBeHidden();
}

async function rootTreeNames(tree) {
  return tree
    .locator(
      ":scope .file-tree-rows > li:not([data-file-tree-parent-key]) .file-tree-name",
    )
    .allTextContents();
}

test("opens Git and selects its destination through declared keyboard contexts", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installTaskGitFixture(page);
  await page.goto(`/tasks/${THREAD_ID}`);

  await activateActionHintIntoPopover(page, /Open Git and GitHub$/);
  const popover = page.locator(
    ".detail-layout-summary caffold-task-detail-git > .task-git-popover",
  );
  await expect(popover).toBeVisible();
  const hint = popoverActionHintDialog(page);
  await expect(hint).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await expect(popover).toBeHidden();

  await page.locator(
    ".detail-layout-summary caffold-task-detail-git > .task-git-button",
  ).click();
  await expect(popover).toBeVisible();
  await expect(hint).toBeHidden();
  await page.keyboard.press("s");
  await expect(
    popover.locator("caffold-scroll-mode-hud .scroll-mode-status"),
  ).toBeHidden();
  await expect(popover).toBeVisible();

  await page.keyboard.press("f");
  await expect(hint).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — Log$/ }),
  ).toBeVisible();
  const compare = hint.getByRole("button", { name: / — Compare$/ });
  await expect(compare).toBeVisible();
  await expect.poll(() => badgeAtRowEndMiddle(
    compare,
    popover.getByRole("button", { name: "Compare", exact: true }),
  )).toEqual({ atEnd: true, middle: true });
  await expect.poll(() => actionHintBadgePresentation(compare)).toEqual({
    backgroundMatches: true,
    borderVisible: true,
    colorMatches: true,
    hasBlockPadding: true,
    position: "absolute",
  });
  const compareCode = await compare.getAttribute("data-action-hint-code");
  expect(compareCode).toBeTruthy();
  await page.keyboard.type(compareCode.toLowerCase());

  await expect(popover).toBeHidden();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/compare`);
  await expect(page.locator("caffold-git-compare-page")).toContainText(
    "example.rs",
  );
});

test("starts Arabic Git menu rows on the right and keeps the badge room on the left", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installTaskGitFixture(page);
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  await page.goto(`/tasks/${THREAD_ID}`);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.locator(".task-git-button").click();
  const popover = page.locator(".task-git-popover:popover-open");
  const compare = popover.getByRole("button", { name: "مقارنة", exact: true });
  await expect(compare).toBeVisible();
  const popoverBox = await popover.boundingBox();
  expect(popoverBox.x).toBeGreaterThanOrEqual(0);
  expect(popoverBox.x + popoverBox.width).toBeLessThanOrEqual(page.viewportSize().width);

  const rightEdges = [];
  for (const row of await popover.locator(":scope > button").all()) {
    const button = await row.boundingBox();
    const icon = await row.locator(".task-git-action-icon").boundingBox();
    const label = await row.locator(".task-git-action-label").boundingBox();
    rightEdges.push(icon.x + icon.width);
    expect(label.x + label.width).toBeLessThan(icon.x);
    const endPadding = await row.evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingLeft));
    expect(button.x + button.width - icon.x - icon.width).toBeLessThan(endPadding);
  }
  expect(new Set(rightEdges).size).toBe(1);
  await captureReviewScreenshot(page, testInfo, "rtl-git-action-menu");

  await page.keyboard.press("f");
  const badge = popoverActionHintDialog(page).getByRole("button", { name: / — مقارنة$/ });
  await expect(badge).toBeVisible();
  await expect.poll(() => badgeAtRowEndMiddle(badge, compare))
    .toEqual({ atEnd: true, middle: true });
  const badgeBox = await badge.boundingBox();
  const labelBox = await compare.locator(".task-git-action-label").boundingBox();
  expect(badgeBox.x + badgeBox.width).toBeLessThan(labelBox.x);
});

test("changing the base ref closes the Task's compared file", { tag: "@server-steady" }, async ({ page }) => {
  await installTaskGitFixture(page);
  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview&file=example.rs`,
  );
  const compare = page.locator("caffold-git-compare-page");
  const diff = compare.locator("caffold-diff-viewer");
  const base = page.getByRole("combobox", { name: "Base ref" });
  await expect(diff).toContainText("new compare");

  await base.selectOption("main");

  await expect(page).toHaveURL(
    `/tasks/${THREAD_ID}/git/compare?base=main&head=feature%2Freview`,
  );
  await expect(base).toHaveValue("main");
  await expect(compare.getByRole("button", { name: "Show compare diff for example.rs" })).toBeVisible();
  await expect(diff).toBeHidden();
});

test("changing the head ref closes the Section's compared file and keeps its review choices", { tag: "@server-steady" }, async ({ page }) => {
  await installTaskGitFixture(page);
  const sectionCompareUrl = "/?section=fixture-section-1&surface=git&tool=compare" +
    "&scope=branch&nav=files&view=source";
  await page.goto(`${sectionCompareUrl}&file=example.rs&base=origin%2Fmain&head=feature%2Freview`);
  const compare = page.locator("caffold-git-compare-page");
  const diff = compare.locator("caffold-diff-viewer");
  const head = page.getByRole("combobox", { name: "Head ref" });
  await expect(diff).toContainText("new compare");

  await head.selectOption("main");

  await expect(page).toHaveURL(`${sectionCompareUrl}&base=origin%2Fmain&head=main`);
  await expect(head).toHaveValue("main");
  await expect(compare.getByRole("button", { name: "Show compare diff for example.rs" })).toBeVisible();
  await expect(diff).toBeHidden();
});

test("opens and reloads a Section compare file relative to its repository", { tag: "@server-changes" }, async ({ page }, testInfo) => {
  const scenario = createSyntaxScenario(testInfo.project.name);
  try {
    await installTaskGitFixture(
      page,
      [taskRecord(THREAD_ID, { rootPath: scenario.rootPath, branch: "feature" })],
      { rootPath: scenario.rootPath, branch: "feature", mockGit: false },
    );
    const compare = "/?section=fixture-section-1&surface=git&tool=compare";
    await page.goto(`${compare}&base=main&head=feature`);
    const view = page.locator("caffold-git-compare-page");
    const file = view.getByRole("button", { name: "Show compare diff for example.js" });
    const diff = view.locator("caffold-diff-viewer");
    const requestedFiles = new Set();
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/git/compare-diff") {
        requestedFiles.add(url.searchParams.get("file"));
      }
    });
    await file.click();
    await expect(page).toHaveURL(`${compare}&file=example.js&base=main&head=feature`);
    await expect(diff).toContainText("answer = 2");

    await page.reload();
    await expect(diff).toContainText("answer = 2");
    expect([...requestedFiles]).toEqual([`${scenario.rootPath}/example.js`]);

    await page.goBack();
    await expect(page).toHaveURL(`${compare}&base=main&head=feature`);
    await expect(file).toBeVisible();
    await expect(diff).toBeHidden();
  } finally {
    await page.goto("about:blank");
    rmSync(scenario.root, { recursive: true, force: true });
  }
});

test("names the Compare range in its file list's heading, shortening a long ref", { tag: ["@desktop", "@phone"] }, async ({ page }) => {
  await installTaskGitFixture(page);
  const longRef = "origin/release/2026-11-quarterly-maintenance-and-header-checks";
  await page.route(/\/api\/git\/refs(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository: { rootPath: ROOT_PATH, branch: "feature/review", dirty: false },
        refs: [
          { name: "main", kind: "local" },
          { name: "feature/review", kind: "local" },
          { name: "origin/main", kind: "remote" },
          { name: longRef, kind: "remote" },
        ],
        currentRef: "feature/review",
        defaultBaseRef: "origin/main",
        defaultHeadRef: "feature/review",
      },
    }),
  );
  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=${encodeURIComponent(longRef)}&head=feature%2Freview`,
  );

  const layout = page.locator("caffold-task-git-layout");
  const tree = page.locator("caffold-git-compare-tree");
  await expect(tree.getByRole("combobox", { name: "Base ref" })).toHaveValue(longRef);
  await expect(tree.getByRole("combobox", { name: "Head ref" })).toHaveValue("feature/review");
  await expect(layout.locator(".task-git-surface > header")).toHaveCount(0);
  await expect(tree.locator("h2")).toHaveText("Compare");
  await expect(tree.locator(".compare-base-ref")).toHaveText(longRef);
  await expect(tree.locator(".compare-head-ref")).toHaveText("feature/review");

  // The long base shortens and the short head stays whole, both on the
  // line under the title, before the counts; the two lines keep clear of the
  // heading's edges, which stand only a touch target apart on a phone.
  const heading = await tree.locator(".compare-tree-panel > header").evaluate((header) => {
    const box = (selector) => header.querySelector(selector).getBoundingClientRect();
    const base = header.querySelector(".compare-base-label");
    const head = header.querySelector(".compare-head-label");
    const bounds = header.getBoundingClientRect();
    const inner = bounds.bottom - Number.parseFloat(getComputedStyle(header).borderBottomWidth);
    return {
      clearOfEdges: box("h2").top - bounds.top >= 2.5 && inner - box(".compare-base-label").bottom >= 2.5,
      baseShortened: base.scrollWidth > base.clientWidth,
      ellipsis: getComputedStyle(base).textOverflow,
      headWhole: head.scrollWidth <= head.clientWidth,
      oneLine: Math.abs(box(".compare-base").top - box(".compare-head").top) <= 1,
      belowTitle: box(".compare-base").top >= box("h2").bottom - 1,
      beforeCounts: box(".compare-head").right <= box(".compare-tree-secondary").left + 1,
      clippedVertically: base.scrollHeight > base.clientHeight + 1,
      overflows: header.scrollWidth > header.clientWidth,
    };
  });
  expect(heading).toEqual({
    clearOfEdges: true,
    baseShortened: true,
    ellipsis: "ellipsis",
    headWhole: true,
    oneLine: true,
    belowTitle: true,
    beforeCounts: true,
    clippedVertically: false,
    overflows: false,
  });
});

test("stands Compare's, a commit's, and Log's list headings as tall as the file's heading", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installTaskGitFixture(page);

  const height = (locator) =>
    locator.evaluate((element) => Math.round(element.getBoundingClientRect().height));

  const fileHeading = (owner) =>
    page.locator(`${owner} caffold-review-file-viewer:not([hidden]) .viewer-panel > header`);

  const compare = `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`;

  await page.goto(compare);
  const compareHeading = page.locator("caffold-git-compare-tree .compare-tree-panel > header");
  await expect(compareHeading).toBeVisible();
  const listHeight = await height(compareHeading);
  // A phone's file heading takes a second row for the file's choices: two
  // touch targets, the list heading's height there, over its border.
  const fileHeight = testInfo.project.name === "phone" ? 2 * listHeight + 1 : listHeight;

  await page.goto(`${compare}&file=example.rs`);
  await expect(page.locator("caffold-git-compare-page caffold-diff-viewer")).toContainText("new compare");
  expect(await height(fileHeading("caffold-git-compare-page"))).toBe(fileHeight);

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}`);
  const commitHeading = page.locator("caffold-commit-changes-tree .commit-tree-panel > header");
  await expect(commitHeading.locator(".commit-tree-summary")).toHaveText(
    `${COMMIT.shortSha} ${COMMIT.subject}`,
  );
  expect(await height(commitHeading)).toBe(listHeight);

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}&file=example.rs`);
  await expect(page.locator("caffold-git-log-commit-page caffold-diff-viewer")).toContainText("new commit");
  expect(await height(fileHeading("caffold-git-log-commit-page"))).toBe(fileHeight);

  await page.goto(`/tasks/${THREAD_ID}/git/log`);
  const logHeading = page.locator("caffold-git-log-list-page .log-list-panel > header");
  await expect(logHeading.locator(".log-list-count")).toHaveText("1 commit");
  expect(await height(logHeading)).toBe(listHeight);

  // Integrated Review's Branch list heads its files the same way.
  await page.getByRole("button", { name: "Branch", exact: true }).click();
  const branchHeading = page.locator(
    "caffold-task-review caffold-git-compare-tree .compare-tree-panel > header",
  );
  await expect(branchHeading.locator(".compare-base-ref")).toHaveText("origin/main");
  expect(await height(branchHeading)).toBe(listHeight);
});

test("lines Git's headings up with the Task header's last button, as Integrated Review's are", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installTaskGitFixture(page);

  // A button's box as it is drawn: the square its pseudo-element paints
  // inside the touch target, its icon where a phone paints no square, or the
  // element itself.
  const drawn = (locator) =>
    locator.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      for (const pseudo of ["::before", "::after"]) {
        const style = getComputedStyle(element, pseudo);
        if (style.content !== "none" && style.position === "absolute") {
          const clear = "rgba(0, 0, 0, 0)";
          if (style.backgroundColor === clear && style.borderTopColor === clear) {
            return element.querySelector("svg").getBoundingClientRect();
          }
          const inset = (side) => Number.parseFloat(style[side]) || 0;
          return {
            left: rect.left + inset("left"),
            right: rect.right - inset("right"),
            top: rect.top + inset("top"),
            bottom: rect.bottom - inset("bottom"),
          };
        }
      }
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    });

  const inner = (locator) =>
    locator.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom - Number.parseFloat(getComputedStyle(element).borderBottomWidth),
      };
    });

  const compare = `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`;

  await page.goto(compare);
  const compareHeading = page.locator("caffold-git-compare-tree .compare-tree-panel > header");
  await expect(compareHeading.locator(".compare-file-count")).toHaveText("3 files");
  // A phone's open file takes the Task header's place, so the header is read
  // once, where every Git screen draws it alike.
  const taskLast = await drawn(page.locator(".task-detail-info-button"));
  const taskGap = taskLast.left - (await drawn(page.locator(".task-terminal-button"))).right;
  const taskInset = (await inner(page.locator(".detail-layout-summary"))).right - taskLast.right;

  // The last button stands where the Task header's does, the one before it as
  // far away as the Task header's buttons stand apart, both centered in the
  // heading's row: a phone's second.
  const expectFileHeading = async (owner) => {
    const viewer = page.locator(`${owner} caffold-review-file-viewer:not([hidden])`);
    const heading = await inner(viewer.locator(".viewer-panel > header"));
    const top = testInfo.project.name === "phone" ? (heading.top + heading.bottom) / 2 : heading.top;
    const details = await drawn(viewer.locator(".file-details-button"));
    const wrap = await drawn(viewer.locator(".viewer-wrap-button"));
    expect(Math.abs(details.right - taskLast.right)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(details.left - wrap.right - taskGap)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(details.top - top - (heading.bottom - details.bottom))).toBeLessThanOrEqual(1);
  };

  const counts = await drawn(compareHeading.locator(".compare-tree-secondary"));
  expect(Math.abs((await inner(compareHeading)).right - counts.right - taskInset))
    .toBeLessThanOrEqual(0.5);

  await page.goto(`${compare}&file=example.rs`);
  await expect(page.locator("caffold-git-compare-page caffold-diff-viewer")).toContainText("new compare");
  await expectFileHeading("caffold-git-compare-page");

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}`);
  const commitHeading = page.locator("caffold-commit-changes-tree .commit-tree-panel > header");
  await expect(commitHeading.locator(".commit-file-count")).toHaveText("3 files");
  const commitCounts = await drawn(commitHeading.locator(".commit-tree-secondary"));
  expect(Math.abs((await inner(commitHeading)).right - commitCounts.right - taskInset))
    .toBeLessThanOrEqual(0.5);

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}&file=example.rs`);
  await expect(page.locator("caffold-git-log-commit-page caffold-diff-viewer")).toContainText("new commit");
  await expectFileHeading("caffold-git-log-commit-page");

  await page.goto(`/tasks/${THREAD_ID}/git/log`);
  const logHeading = page.locator("caffold-git-log-list-page .log-list-panel > header");
  await expect(logHeading.locator(".log-list-count")).toHaveText("1 commit");
  const fetch = await drawn(logHeading.locator(".log-fetch-button"));
  const log = await inner(logHeading);
  expect(Math.abs(fetch.right - taskLast.right)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(fetch.top - log.top - (log.bottom - fetch.bottom))).toBeLessThanOrEqual(1);
});

test("stands Git's headings, rows, and buttons on a phone's edge line, an open file's heading leading the screen", { tag: "@phone" }, async ({
  page,
}) => {
  await installTaskGitFixture(page);
  const width = page.viewportSize().width;

  // Where a box's text starts.
  const textLeft = (locator) =>
    locator.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().left;
    });

  const expectOnLine = async (left, line) =>
    expect(Math.abs(left - line)).toBeLessThanOrEqual(0.5);

  const compare = `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`;

  await page.goto(compare);
  const compareTree = page.locator("caffold-git-compare-tree");
  await expect(compareTree.locator(".compare-file-count")).toHaveText("3 files");
  // The edge line, where the workspace's Back draws its icon.
  const line = await page
    .locator(".task-workspace-back svg")
    .evaluate((icon) => icon.getBoundingClientRect().left);
  await expectOnLine(await textLeft(compareTree.locator(".compare-tree-panel > header h2")), line);
  await expectOnLine(await textLeft(compareTree.locator("[data-file-tree-status] .file-tree-status-code").first()), line);

  await page.goto(`${compare}&file=example.rs`);
  await expect(page.locator("caffold-git-compare-page caffold-diff-viewer")).toContainText("new compare");
  await expect(page.locator(".detail-layout-summary")).toBeHidden();
  await expect(page.locator(".task-workspace-back")).toBeHidden();
  await expect(page.locator(".task-workspace-switcher")).toBeHidden();
  const fileBack = page.getByRole("button", { name: "Back to compare" });
  await expectOnLine(
    await fileBack.locator("svg").evaluate((icon) => icon.getBoundingClientRect().left),
    line,
  );
  await fileBack.click();
  await expect(page).toHaveURL(compare);
  await expect(page.locator(".detail-layout-summary")).toBeVisible();

  await page.goto(`/tasks/${THREAD_ID}/git/log`);
  const log = page.locator("caffold-git-log-list-page");
  await expect(log.locator(".log-list-count")).toHaveText("1 commit");
  await expectOnLine(await textLeft(log.locator(".log-list-panel > header h2")), line);
  await expectOnLine(await textLeft(log.locator(".log-subject").first()), line);
  const diff = await log.locator(".log-review-button").first().boundingBox();
  await expectOnLine(width - (diff.x + diff.width), line);

  // The commit's own Back leaves; the workspace's at the top leads to the Log.
  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}`);
  const commitTree = page.locator("caffold-commit-changes-tree");
  await expect(commitTree.locator(".commit-file-count")).toHaveText("3 files");
  await expect(commitTree.locator(".commit-tree-back")).toBeHidden();
  await expectOnLine(await textLeft(commitTree.locator(".commit-tree-panel > header h2")), line);
  await expectOnLine(await textLeft(commitTree.locator("[data-file-tree-status] .file-tree-status-code").first()), line);
  const back = page.locator(".task-workspace-back");
  await expect(back).toHaveAttribute("aria-label", "Back to log");
  await back.click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/log`);
  await expect(back).toHaveAttribute("aria-label", "Back to tasks");
});

test("leads a commit's Back to the Log from the top while the Task list is out of sight", { tag: "@desktop" }, async ({
  page,
}) => {
  await installTaskGitFixture(page);
  const back = page.locator(".task-workspace-back");
  const commitBack = page.locator("caffold-commit-changes-tree .commit-tree-back");
  await page.setViewportSize({ width: 700, height: 800 });
  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}`);
  await expect(page.locator("caffold-commit-changes-tree .commit-file-count")).toHaveText("3 files");
  await expect(back).toHaveAttribute("aria-label", "Back to log");
  await expect(back).toBeVisible();
  await expect(commitBack).toBeHidden();

  // A file keeps the list toggle at the top, with no Back there.
  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}&file=example.rs`);
  await expect(page.locator("caffold-git-log-commit-page caffold-diff-viewer")).toContainText("new commit");
  await expect(back).toBeHidden();

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}`);
  await expect(back).toBeVisible();
  await back.click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/log`);

  // Beside the Task list the commit's own Back leads there.
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}`);
  await expect(commitBack).toBeVisible();
  await expect(back).toBeHidden();
});

test("hands Compare ref and separator Hints to their native controls", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installTaskGitFixture(page);
  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`,
  );

  const comparePage = page.locator("caffold-git-compare-page");
  const tree = comparePage.locator("caffold-git-compare-tree");
  const primary = tree.locator(".compare-tree-primary");
  const base = tree.getByRole("combobox", { name: "Base ref" });
  const head = tree.getByRole("combobox", { name: "Head ref" });
  const separator = comparePage.getByRole("separator", {
    name: "Resize review side panel",
  });
  await expect(base).toHaveValue("origin/main");
  await expect(head).toHaveValue("feature/review");
  await page.mouse.move(0, 0);
  await base.evaluate((element) => element.blur());
  const resting = await focusLook(primary, ".compare-base-ref");

  // Base and Head read as their refs in full, without a box, under the
  // title; each one's transparent select covers its column of the heading,
  // the title included, at least a compact touch target tall.
  const look = await primary.evaluate((element) => {
    const box = (selector) => element.querySelector(selector).getBoundingClientRect();
    const covers = (select, face) =>
      select.top <= box("h2").top + 1 &&
      select.bottom >= face.bottom - 1 &&
      select.left <= face.left + 1 &&
      select.right >= face.right - 1;
    const baseSelect = box("[data-compare-base-ref]");
    const headSelect = box("[data-compare-head-ref]");
    const baseLabel = element.querySelector(".compare-base-label");
    const headLabel = element.querySelector(".compare-head-label");
    return {
      opacity: getComputedStyle(element.querySelector("[data-compare-base-ref]")).opacity,
      border: getComputedStyle(element.querySelector(".compare-base")).borderTopWidth,
      fullValues:
        baseLabel.scrollWidth <= baseLabel.clientWidth &&
        headLabel.scrollWidth <= headLabel.clientWidth,
      separatorBetween:
        box(".compare-base").right <= box(".compare-ref-separator").left + 1 &&
        box(".compare-ref-separator").right <= box(".compare-head").left + 1,
      baseCovered: covers(baseSelect, box(".compare-base")),
      headCovered: covers(headSelect, box(".compare-head")),
      apart: baseSelect.right <= headSelect.left + 1,
      pressHeight: Math.round(baseSelect.height),
    };
  });
  expect(look).toEqual({
    opacity: "0",
    border: "0px",
    fullValues: true,
    separatorBetween: true,
    baseCovered: true,
    headCovered: true,
    apart: true,
    pressHeight: testInfo.project.name === "desktop" ? 30 : 40,
  });

  await base.hover();
  const hovered = await focusLook(primary, ".compare-base-ref");
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift");
  await base.evaluate((element) => element.focus());
  expect(await base.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  const focused = await focusLook(primary, ".compare-base-ref");
  expect(focused).not.toEqual(resting);
  expect(hovered).toEqual(await pointerHovers(page) ? focused : resting);

  const hint = await enterActionHints(page);
  await expect(
    hint.getByLabel(/ — Choose Base ref \(current origin\/main\)$/),
  ).toBeVisible();
  await expect(
    hint.getByLabel(/ — Choose Head ref \(current feature\/review\)$/),
  ).toBeVisible();
  if (testInfo.project.name === "phone") {
    await expect(
      hint.getByLabel(/ — Resize review side panel$/),
    ).toHaveCount(0);
  } else {
    await expect(
      hint.getByLabel(/ — Resize review side panel$/),
    ).toBeVisible();
  }
  await captureReviewScreenshot(
    page,
    testInfo,
    "git-compare-native-control-hints",
  );
  await page.keyboard.press("Escape");

  await activateActionHint(
    page,
    "Choose Base ref (current origin/main)",
  );
  await expect(base).toBeFocused();
  await base.selectOption("main");
  await expect(page).toHaveURL(
    new RegExp(`^.*\/tasks\/${THREAD_ID}\/git\/compare\\?base=main&head=feature%2Freview$`),
  );
  await expect(base).toHaveValue("main");

  await activateActionHint(
    page,
    "Choose Head ref (current feature/review)",
  );
  await expect(head).toBeFocused();
  await page.keyboard.press("Escape");

  if (testInfo.project.name === "phone") {
    await expect(separator).toBeHidden();
    return;
  }

  const before = Number(await separator.getAttribute("aria-valuenow"));
  await activateActionHint(page, "Resize review side panel");
  await expect(separator).toBeFocused();
  await separator.press("ArrowRight");
  await expect.poll(async () =>
    Number(await separator.getAttribute("aria-valuenow"))
  ).toBeGreaterThan(before);
  const resized = await separator.getAttribute("aria-valuenow");
  // Escape leaves the separator, moving the focus nowhere else.
  await separator.press("Escape");
  await expect(separator).not.toBeFocused();
  await expect(separator).toHaveAttribute("aria-valuenow", resized);
});

test("clamps the Compare tree when the window narrows so the viewer keeps its minimum width", { tag: "@desktop" }, async ({
  page,
}) => {
  await installTaskGitFixture(page);
  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`,
  );

  const compareBrowser = page.locator("caffold-git-compare-browser");
  const separator = compareBrowser.getByRole("separator", {
    name: "Resize review side panel",
  });
  await expect(separator).toBeVisible();
  await separator.press("End");
  const widened = Number(await separator.getAttribute("aria-valuenow"));

  await page.setViewportSize({ ...page.viewportSize(), width: 900 });
  await expect.poll(async () =>
    Number(await separator.getAttribute("aria-valuenow"))
  ).toBeLessThan(widened);
  const split = await compareBrowser.evaluate((browser) => {
    const part = (name) => browser.shadowRoot.querySelector(name).getBoundingClientRect();
    const tree = part("caffold-git-compare-tree");
    const resizer = browser.shadowRoot
      .querySelector("caffold-split-view")
      .shadowRoot.querySelector("caffold-pane-resizer")
      .getBoundingClientRect();
    const viewer = part("caffold-review-file-viewer");
    return {
      treeEnd: tree.right,
      separatorCenter: resizer.left + resizer.width / 2,
      viewerWidth: viewer.width,
    };
  });
  expect(split.separatorCenter).toBeCloseTo(split.treeEnd, 0);
  expect(Math.round(split.viewerWidth)).toBeGreaterThanOrEqual(320);
});

test("rereads Compare when a ref moves and scrolls the exact visible Compare tree and diff from the root", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, height: 360 });
  const counts = await installTaskGitFixture(page, [taskRecord()], {
    largeCompare: true,
    longDiff: true,
  });
  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`,
  );

  const treeScroll = page.locator(
    "caffold-git-compare-page caffold-file-tree .file-tree-scroll",
  );
  const workspace = page.locator(".task-workspace-surface");
  const selector = page.locator("caffold-scroll-surface-selector > dialog:modal");
  const hud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );

  await expect.poll(() => treeScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await emitRefsChanged(page, 2);
  await expect.poll(() => counts.refs).toBe(2);
  await expect.poll(() => counts.compare).toBe(2);

  if (testInfo.project.name === "phone") {
    await workspace.focus();
    await page.keyboard.press("s");
    await expect(selector).toBeHidden();
    await expect(hud).toContainText("Scroll: Compared files");
    await page.keyboard.press("j");
    await expect.poll(() => treeScroll.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await treeScroll.evaluate((element) => {
      element.scrollTop = 0;
    });
  }

  await page
    .locator('caffold-git-compare-page button[data-file-tree-path="src/example.rs"]')
    .click();
  const diffScroll = page.locator(
    "caffold-git-compare-page caffold-review-file-viewer:not([hidden]) " +
      "caffold-diff-viewer .diff-lines",
  );
  await expect(diffScroll).toContainText("new compare 80");
  await expect.poll(() => diffScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);

  // Opening the file went through its route, which reread the comparison
  // before drawing the diff, so the counts start here. An open file is reread
  // with its comparison; the file's heading offers no Refresh of its own.
  const refsRequests = counts.refs;
  const compareRequests = counts.compare;
  const compareDiffRequests = counts.compareDiff;
  await emitRefsChanged(page, 3);
  await expect.poll(() => counts.refs).toBe(refsRequests + 1);
  await expect.poll(() => counts.compare).toBe(compareRequests + 1);
  await expect.poll(() => counts.compareDiff).toBe(compareDiffRequests + 1);
  await expect(
    page.locator("caffold-git-compare-page").getByRole("button", { name: /^Refresh/ }),
  ).toHaveCount(0);

  await workspace.focus();
  await page.keyboard.press("s");
  // Below a wide window an open file takes the width: the phone shows it
  // alone and the drawer folds the list away.
  if (testInfo.project.name !== "desktop") {
    await expect(selector).toBeHidden();
    await expect(hud).toContainText("Scroll: example.rs diff");
  } else {
    await expect(selector).toBeVisible();
    const badges = selector.locator("button[data-scroll-surface-code]");
    await expect(badges).toHaveCount(2);
    expect(new Set(await badges.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("aria-label")
        .replace(/^[A-Z]+ — /, ""))
    ))).toEqual(new Set(["Compared files", "example.rs diff"]));

    await selector.getByLabel(/^[A-Z]+ — Compared files$/).click();
    const diffBeforeTreeScroll = await diffScroll.evaluate(
      (element) => element.scrollTop,
    );
    await page.keyboard.press("j");
    await expect.poll(() => treeScroll.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    expect(await diffScroll.evaluate((element) => element.scrollTop)).toBe(
      diffBeforeTreeScroll,
    );
    await page.keyboard.press("Escape");

    await workspace.focus();
    await page.keyboard.press("s");
    await selector.getByLabel(/^[A-Z]+ — example\.rs diff$/).click();
    await expect(hud).toContainText("Scroll: example.rs diff");
  }

  const treeBeforeDiffScroll = await treeScroll.evaluate(
    (element) => element.scrollTop,
  );
  await page.keyboard.press("j");
  await expect.poll(() => diffScroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  expect(await treeScroll.evaluate((element) => element.scrollTop)).toBe(
    treeBeforeDiffScroll,
  );
  await page.keyboard.press("Escape");
  await expect(hud).toBeHidden();
});

test("uses Log actions and scrolls the exact visible Commit tree and diff from the root", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, height: 360 });
  await installTaskGitFixture(page, [taskRecord()], {
    commitBody: "Retained commit body for keyboard expansion.",
    largeCommit: true,
    largeLog: true,
    longDiff: true,
  });
  await page.goto(`/tasks/${THREAD_ID}/git/log`);

  const workspace = page.locator(".task-workspace-surface");
  const selector = page.locator("caffold-scroll-surface-selector > dialog:modal");
  const hud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );
  const logScroll = page.locator("caffold-git-log-list-page .log-list");
  await expect.poll(() => logScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);

  await activateActionHint(page, /Expand commit body for abcdef1$/);
  const commitBodyToggle = page.locator(
    `caffold-git-log-list-page button[data-action="toggle-commit-body"]` +
      `[data-commit-sha="${COMMIT.sha}"]`,
  );
  await expect(commitBodyToggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("caffold-git-log-list-page .log-body")).toHaveText(
    "Retained commit body for keyboard expansion.",
  );
  await activateActionHint(page, /Collapse commit body for abcdef1$/);
  await expect(commitBodyToggle).toHaveAttribute("aria-expanded", "false");

  await workspace.focus();
  await page.keyboard.press("s");
  await expect(selector).toBeHidden();
  await expect(hud).toContainText("Scroll: Git log");
  await page.keyboard.press("j");
  await expect.poll(() => logScroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await logScroll.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));

  await activateActionHint(
    page,
    new RegExp(`Open commit diff for ${COMMIT.shortSha} ${COMMIT.subject}$`),
  );
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}`);
  const treeScroll = page.locator(
    "caffold-git-log-commit-page caffold-file-tree .file-tree-scroll",
  );
  await expect.poll(() => treeScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);

  const commitSeparator = page.locator(
    "caffold-git-log-commit-page",
  ).getByRole("separator", { name: "Resize review side panel" });
  if (testInfo.project.name === "phone") {
    await expect(commitSeparator).toBeHidden();
    const commitHints = await enterActionHints(page);
    await expect(
      commitHints.getByLabel(/ — Resize review side panel$/),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
  } else {
    const before = Number(
      await commitSeparator.getAttribute("aria-valuenow"),
    );
    await activateActionHint(page, "Resize review side panel");
    await expect(commitSeparator).toBeFocused();
    await commitSeparator.press("ArrowRight");
    await expect.poll(async () =>
      Number(await commitSeparator.getAttribute("aria-valuenow"))
    ).toBeGreaterThan(before);
  }

  const generatedDirectory = page.locator(
    'caffold-git-log-commit-page button[data-file-tree-path="generated"]',
  );
  const generatedFile = page.locator(
    'caffold-git-log-commit-page button[data-file-tree-relative-path="generated/commit-001.rs"]',
  );
  await expect(generatedDirectory).toHaveAccessibleName("Collapse generated");
  await expect(generatedDirectory).toHaveAttribute("aria-expanded", "true");
  await expect(generatedFile).toBeVisible();

  const directoryTop = await generatedDirectory.evaluate(
    (element) => element.getBoundingClientRect().top,
  );
  const directoryHints = await enterActionHints(page);
  await expect(directoryHints.getByLabel(/Collapse generated$/)).toBeVisible();
  await captureReviewScreenshot(
    page,
    testInfo,
    "task-git-directory-disclosure-hints",
  );
  await page.keyboard.press("Escape");

  await activateActionHint(page, /Collapse generated$/);
  await expect(generatedDirectory).toHaveAccessibleName("Modified. Expand generated");
  await expect(generatedDirectory).toHaveAttribute("aria-expanded", "false");
  await expect(generatedFile).toHaveCount(0);
  await expect(generatedDirectory).toBeFocused();
  await expect
    .poll(() =>
      generatedDirectory.evaluate(
        (element) => element.getBoundingClientRect().top,
      )
    )
    .toBeCloseTo(directoryTop, 1);

  await activateActionHint(page, /Expand generated$/);
  await expect(generatedDirectory).toHaveAccessibleName("Collapse generated");
  await expect(generatedDirectory).toHaveAttribute("aria-expanded", "true");
  await expect(generatedFile).toBeVisible();

  if (testInfo.project.name === "phone") {
    await workspace.focus();
    await page.keyboard.press("s");
    await expect(selector).toBeHidden();
    await expect(hud).toContainText("Scroll: Commit files");
    await page.keyboard.press("j");
    await expect.poll(() => treeScroll.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await treeScroll.evaluate((element) => {
      element.scrollTop = 0;
    });
  }

  const exampleFile = page.locator(
    'caffold-git-log-commit-page button[data-file-tree-path="src/example.rs"]',
  );
  await exampleFile.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  await activateActionHint(page, /Show commit diff for example\.rs$/);
  const diffScroll = page.locator(
    "caffold-git-log-commit-page caffold-review-file-viewer:not([hidden]) " +
      "caffold-diff-viewer .diff-lines",
  );
  await expect(diffScroll).toContainText("new commit 80");
  await expect.poll(() => diffScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await treeScroll.evaluate((element) => {
    element.scrollTop = 0;
  });

  await workspace.focus();
  await page.keyboard.press("s");
  // Below a wide window an open file takes the width: the phone shows it
  // alone and the drawer folds the list away.
  if (testInfo.project.name !== "desktop") {
    await expect(selector).toBeHidden();
    await expect(hud).toContainText("Scroll: example.rs diff");
  } else {
    await expect(selector).toBeVisible();
    const badges = selector.locator("button[data-scroll-surface-code]");
    await expect(badges).toHaveCount(2);
    expect(new Set(await badges.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("aria-label")
        .replace(/^[A-Z]+ — /, ""))
    ))).toEqual(new Set(["Commit files", "example.rs diff"]));

    await selector.getByLabel(/^[A-Z]+ — Commit files$/).click();
    await page.keyboard.press("j");
    await expect.poll(() => treeScroll.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    expect(await diffScroll.evaluate((element) => element.scrollTop)).toBe(0);
    await page.keyboard.press("Escape");

    await workspace.focus();
    await page.keyboard.press("s");
    await selector.getByLabel(/^[A-Z]+ — example\.rs diff$/).click();
  }

  const treeBeforeDiffScroll = await treeScroll.evaluate(
    (element) => element.scrollTop,
  );
  await page.keyboard.press("j");
  await expect.poll(() => diffScroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  expect(await treeScroll.evaluate((element) => element.scrollTop)).toBe(
    treeBeforeDiffScroll,
  );
  await page.keyboard.press("Escape");
  await expect(hud).toBeHidden();
});

test("applies the global ordering to Compare and Commit without refetching", { tag: "@server-steady" }, async ({
  page,
}) => {
  const counts = await installTaskGitFixture(page);
  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`,
  );
  const compareTree = page.locator(
    "caffold-git-compare-page caffold-file-tree",
  );
  await expect(compareTree).toBeVisible();
  await expect(compareTree.locator(".file-tree-scroll")).toHaveCSS("direction", "ltr");
  await expect
    .poll(() => rootTreeNames(compareTree))
    .toEqual(["nested", "alpha.rs", "example.rs"]);
  expect(counts.compare).toBe(1);

  const settingsModule = await importPageModule(page, "/assets/settings.js");
  await settingsModule.evaluate((settings) => {
    settings.setFileSortMode("name");
    settings.setFileTreeDirection("rtl");
  });
  await expect
    .poll(() => rootTreeNames(compareTree))
    .toEqual(["alpha.rs", "example.rs", "nested"]);
  await expect(compareTree.locator(".file-tree-scroll")).toHaveCSS("direction", "rtl");
  expect(counts.compare).toBe(1);

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}`);
  const commitTree = page.locator("caffold-commit-changes-tree caffold-file-tree");
  await expect(commitTree).toBeVisible();
  await expect(commitTree.locator(".file-tree-scroll")).toHaveCSS("direction", "rtl");
  await expect
    .poll(() => rootTreeNames(commitTree))
    .toEqual(["alpha.rs", "example.rs", "nested"]);
  expect(counts.commit).toBe(1);

  const logSettingsModule = await importPageModule(page, "/assets/settings.js");
  await logSettingsModule.evaluate((settings) => {
    settings.setFileSortMode("folders-first");
  });
  await expect
    .poll(() => rootTreeNames(commitTree))
    .toEqual(["nested", "alpha.rs", "example.rs"]);
  expect(counts.commit).toBe(1);
});

test("reloads Task-scoped Compare and releases its refs watch while inactive", { tag: "@all-viewports" }, async ({ page }) => {
  const counts = await installTaskGitFixture(page);
  const compareUrl =
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`;
  await page.goto(compareUrl);

  const layout = page.locator("caffold-task-git-layout");
  await expect(layout).toBeVisible();
  await expect(page.locator("caffold-git-compare-page")).toContainText("example.rs");
  await expect(layout.locator(".task-git-surface > header")).toHaveCount(0);
  await expect.poll(() => counts.compare).toBe(1);
  await expect.poll(() => counts.refs).toBe(1);

  await emitGitTaskEvent(page, 2);
  await expect(page.locator("caffold-git-compare-page")).toContainText("example.rs");
  await expect(page.locator("caffold-git-compare-page")).not.toContainText(
    "Loading compare...",
  );
  expect(counts.compare).toBe(1);
  expect(counts.refs).toBe(1);

  await layout.evaluate((element) => {
    element.dataset.testIdentity = "retained";
  });
  await expect
    .poll(() =>
      activeWatchSubscriptionId(page, {
        registryKey: GIT_WATCH_REGISTRY_KEY,
      }),
    )
    .not.toBeNull();
  const initialWatchSubscriptionId = await activeWatchSubscriptionId(page, {
    registryKey: GIT_WATCH_REGISTRY_KEY,
  });

  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}`);
  await expect(layout).toBeHidden();
  await expect(layout).toHaveAttribute("data-test-identity", "retained");
  await expect
    .poll(() =>
      isWatchSubscriptionClosed(page, initialWatchSubscriptionId, {
        registryKey: GIT_WATCH_REGISTRY_KEY,
      }),
    )
    .toBe(true);

  await chooseGitTool(page, "Compare");
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/compare`);
  await expect(layout).toHaveAttribute("data-test-identity", "retained");
  await expect.poll(() => counts.compare).toBe(2);
  await expect.poll(() => counts.refs).toBe(2);
  await expect
    .poll(() =>
      activeWatchSubscriptionId(page, {
        registryKey: GIT_WATCH_REGISTRY_KEY,
      }),
    )
    .not.toBeNull();
  const resumedWatchSubscriptionId = await activeWatchSubscriptionId(page, {
    registryKey: GIT_WATCH_REGISTRY_KEY,
  });
  expect(resumedWatchSubscriptionId).not.toBe(initialWatchSubscriptionId);

  await page.reload();
  await expect(page.locator("caffold-git-compare-page")).toContainText("example.rs");
  await expect.poll(() => counts.compare).toBe(3);
});

test("reloads Section-scoped Log from the Section repository context", { tag: "@server-steady" }, async ({
  page,
}) => {
  const counts = await installTaskGitFixture(page);
  await page.goto("/?section=fixture-section-1&surface=git&tool=log");

  await expect(page).toHaveURL(
    "/?section=fixture-section-1&surface=git&tool=log",
  );
  await expect(
    page.locator("caffold-section-detail-summary h2"),
  ).toHaveText(ROOT_PATH.split("/").at(-1));
  const layout = page.locator("caffold-task-git-layout");
  await expect(layout).toBeVisible();
  await expect(page.locator("caffold-git-log-list-page")).toContainText(
    COMMIT.subject,
  );
  await expect.poll(() => counts.log).toBe(1);
  await expect.poll(() =>
    layout.evaluate((element) => element.repository?.rootPath ?? null)
  ).toBe(ROOT_PATH);
  expect(counts.fetch).toBe(0);

  await layout.getByRole("button", { name: "Fetch remote default branch" }).click();
  await expect(layout.locator(".log-list-count")).toHaveText("1 commit");
  await expect(layout.locator(".log-list-branch")).toHaveText("feature/review");
  await expect(layout.locator(".log-list-relationship")).toHaveText(
    "3 ahead, 2 behind main",
  );
  expect(counts.fetch).toBe(1);
  expect(counts.log).toBe(1);
});

test("opens and reloads a Section commit file relative to its repository", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskGitFixture(page, [taskRecord()], { logTotalPages: 2 });
  const log = "/?section=fixture-section-1&surface=git&tool=log";
  await page.goto(`${log}&page=2&sha=${COMMIT.sha}`);
  const commit = page.locator("caffold-git-log-commit-page");
  const file = commit.getByRole("button", { name: "Show commit diff for example.rs" });
  await file.click();
  await expect(page).toHaveURL(`${log}&file=example.rs&page=2&sha=${COMMIT.sha}`);
  const diff = commit.locator("caffold-diff-viewer");
  await expect(diff).toContainText("new commit");

  await page.reload();
  await expect(diff).toContainText("new commit");

  await page.goBack();
  await expect(page).toHaveURL(`${log}&page=2&sha=${COMMIT.sha}`);
  await expect(file).toBeVisible();
  await expect(diff).toBeHidden();
});

test("reopens the Section Git log while its previous visit is still loading", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskGitFixture(page);
  const reads = [];
  await page.route(/\/api\/git\/log(?:\?|$)/, (route) => {
    reads.push(route);
  });
  const logUrl = "/?section=fixture-section-1&surface=git&tool=log";
  await page.goto(logUrl);
  await expect.poll(() => reads.length).toBe(1);

  await page.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(page).toHaveURL("/?section=fixture-section-1&surface=review");
  await page.goBack();
  await expect(page).toHaveURL(logUrl);
  await expect.poll(() => reads.length).toBe(2);
  await reads[1].fallback();
  const log = page.locator("caffold-git-log-list-page");
  await expect(log).toBeVisible();
  await expect(log).toContainText(COMMIT.subject);

  await Promise.all([
    page.waitForEvent("requestfinished", (request) => request === reads[0].request()),
    reads[0].fulfill({
      json: singleCommitLog(ROOT_PATH, "Commit from the previous visit"),
    }),
  ]);
  await expect(log).toContainText(COMMIT.subject);
  await expect(log).not.toContainText("Commit from the previous visit");
});

test("reads the new Section repository when the Git log address stays the same", { tag: "@server-changes" }, async ({ page }) => {
  const tasks = [taskRecord()];
  await installTaskGitFixture(page, tasks);
  const logUrl = "/?section=fixture-section-1&surface=git&tool=log";
  await page.goto(logUrl);
  const log = page.locator("caffold-git-log-list-page");
  await expect(log).toContainText(COMMIT.subject);

  tasks[0] = taskRecord(THREAD_ID, { rootPath: "other" });
  await page.route(/\/api\/git\/log(?:\?|$)/, (route) => {
    const path = new URL(route.request().url()).searchParams.get("path");
    return route.fulfill({ json: singleCommitLog(path, `Latest commit in ${path}`) });
  });
  await page.locator("caffold-active-task-list").evaluate((list) => list.loadTasks({ force: true }));
  await expect(page).toHaveURL(logUrl);
  await expect(log).toContainText("Latest commit in other");
  await expect(log).not.toContainText(COMMIT.subject);
});

test("reuses the Git log across Task stream updates during and after loading", { tag: "@server-changes" }, async ({
  page,
}) => {
  const counts = await installTaskGitFixture(page);
  const firstLog = Promise.withResolvers();
  await page.route(/\/api\/git\/log(?:\?|$)/, (route) => firstLog.resolve(route), { times: 1 });
  await page.goto(`/tasks/${THREAD_ID}/git/log`);
  const pending = await firstLog.promise;
  await emitGitTaskEvent(page, 2);
  await pending.fallback();
  const logPage = page.locator("caffold-git-log-list-page");
  await expect(logPage).toContainText(COMMIT.subject);
  expect(counts.log).toBe(1);

  await emitGitTaskEvent(page, 3);

  await expect(logPage).toContainText(COMMIT.subject);
  await expect(logPage).not.toContainText("Loading log...");
  expect(counts.log).toBe(1);
});

test("folds the Compare tree when the open file is selected from the drawer", { tag: "@foldable" }, async ({
  page,
}) => {
  const counts = await installTaskGitFixture(page, [taskRecord()]);
  const compareUrl =
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`;
  const toggle = page.locator("caffold-task-workspace .task-workspace-side-pane-toggle");
  const compare = page.locator("caffold-git-compare-browser");
  const compareTree = compare.locator("caffold-git-compare-tree");
  const compareStrip = compare.locator("caffold-split-view .split-view-strip");

  await page.goto(compareUrl);
  await expect(compareTree).toBeVisible();
  await expect(compareStrip).toBeHidden();

  await page.goto(`${compareUrl}&file=example.rs`);
  await expect(compare.locator("caffold-diff-viewer")).toContainText("new compare");
  await expect(compareTree).toBeHidden();
  await expect(compareStrip).toHaveText("Changes 3");
  await expect(compareStrip).toHaveAccessibleName(
    "Show review side panel, Changes 3",
  );
  await expect(compare.getByRole("button", { name: "Back to compare" })).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  await compareStrip.click();
  await expect(compareTree).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  // Choosing the open file folds the drawer even when the route stays put.
  await compare.locator('button[data-file-tree-path="src/example.rs"]').click();
  await expect(compareTree).toBeHidden();
  await expect(compare.locator("caffold-diff-viewer")).toContainText("new compare");
  await expect(compareStrip).toBeFocused();
  expect(counts.compareDiff).toBe(1);
});

test("folds the Commit tree when the shade or the open file is selected", { tag: "@foldable" }, async ({
  page,
}) => {
  await installTaskGitFixture(page, [taskRecord()]);
  const toggle = page.locator("caffold-task-workspace .task-workspace-side-pane-toggle");
  const commit = page.locator("caffold-git-log-commit-page");
  const commitTree = commit.locator("caffold-commit-changes-tree");
  const commitStrip = commit.locator("caffold-split-view .split-view-strip");

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}&file=example.rs`);
  await expect(commit.locator("caffold-diff-viewer")).toContainText("new commit");
  await expect(commitTree).toBeHidden();
  await expect(commitStrip).toHaveText("Changes 3");

  await toggle.click();
  await expect(commitTree).toBeVisible();
  const dim = commit.locator("caffold-split-view .split-view-dim");
  const dimBox = await dim.boundingBox();
  await dim.click({ position: { x: dimBox.width - 24, y: dimBox.height / 2 } });
  await expect(commitTree).toBeHidden();

  await commitStrip.click();
  await expect(commitTree).toBeVisible();
  await commitTree.locator('button[data-file-tree-path="src/example.rs"]').click();
  await expect(commitTree).toBeHidden();
  await expect(commit.locator("caffold-diff-viewer")).toContainText("new commit");
  await expect(commitStrip).toBeFocused();
});

test("ends a compared file and a commit's file with the files around them", { tag: "@server-changes" }, async ({
  page,
}) => {
  const counts = await installTaskGitFixture(page, [taskRecord()]);
  const compare = page.locator("caffold-git-compare-browser");
  const commit = page.locator("caffold-git-log-commit-page");

  const name = (path) => path.split("/").at(-1);

  const order = (host) =>
    host.locator('button[data-file-tree-kind="file"]').evaluateAll((buttons) =>
      buttons.map((button) => button.dataset.fileTreeRelativePath)
    );

  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview&file=example.rs`,
  );
  await expect(compare.locator("caffold-diff-viewer")).toContainText("new compare");
  const compared = await order(compare);
  const at = compared.indexOf("example.rs");
  const cards = compare.getByRole("navigation", { name: "Changed files" });
  const previous = cards.locator(".viewer-adjacent-previous");
  const next = cards.locator(".viewer-adjacent-next");
  if (at > 0) {
    await expect(previous).toContainText(name(compared[at - 1]));
  } else {
    await expect(previous).toHaveCount(0);
  }
  if (at < compared.length - 1) {
    await expect(next).toContainText(name(compared[at + 1]));
  } else {
    await expect(next).toHaveCount(0);
  }

  counts.compareFiles.push({
    path: "src/extra.rs",
    repoRelativePath: "extra.rs",
    status: "A",
  });
  const compareRequests = counts.compare;
  await emitRefsChanged(page, 2);
  await expect.poll(() => counts.compare).toBe(compareRequests + 1);
  await expect(next).toContainText("extra.rs");

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}&file=example.rs`);
  await expect(commit.locator("caffold-diff-viewer")).toContainText("new commit");
  const committed = await order(commit);
  await expect(commit.getByRole("navigation", { name: "Changed files" })).toContainText(
    name(committed[committed.indexOf("example.rs") > 0 ? committed.indexOf("example.rs") - 1 : 1]),
  );
});

test("shows the Compare tree and file in turn only up to 560px", { tag: "@desktop" }, async ({
  page,
}) => {
  await installTaskGitFixture(page, [taskRecord()]);
  const compare = page.locator("caffold-git-compare-browser");
  const compareTree = compare.locator("caffold-git-compare-tree");
  const viewer = compare.locator("caffold-review-file-viewer");
  const strip = compare.locator("caffold-split-view .split-view-strip");
  const back = compare.getByRole("button", { name: "Back to compare" });

  await page.setViewportSize({ width: 700, height: 800 });
  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview&file=example.rs`,
  );
  await expect(compare.locator("caffold-diff-viewer")).toContainText("new compare");
  await expect(strip).toBeVisible();
  await expect(viewer).toBeVisible();
  await expect(back).toBeHidden();

  await page.setViewportSize({ width: 560, height: 800 });
  await expect(strip).toBeHidden();
  await expect(compareTree).toBeHidden();
  await expect(viewer).toBeVisible();
  await expect(back).toBeVisible();
  // Back from the file points back, as Integrated Review's does.
  await expect(back).toHaveAttribute("data-close-mode", "back");
  await back.click();
  await expect(compareTree).toBeVisible();
  await expect(viewer).toBeHidden();
});

test("collapses the Compare and Commit trees from the corner toggle, each remembered on its own", { tag: "@desktop" }, async ({
  page,
}) => {
  await installTaskGitFixture(page, [taskRecord()]);
  const compareUrl =
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`;
  const toggle = page.locator("caffold-task-workspace .task-workspace-side-pane-toggle");
  const compare = page.locator("caffold-git-compare-browser");
  const compareTree = compare.locator("caffold-git-compare-tree");
  const commit = page.locator("caffold-git-log-commit-page");
  const commitTree = commit.locator("caffold-commit-changes-tree");

  const stored = (kind) =>
    page.evaluate(
      (key) => window.localStorage.getItem(key),
      `caffold:pane-collapsed:${kind}`,
    );

  const viewerFills = (host) =>
    host.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const viewer = element.shadowRoot
        .querySelector("caffold-review-file-viewer")
        .getBoundingClientRect();
      return Math.abs(viewer.left - bounds.left) <= 1 &&
        Math.abs(viewer.width - bounds.width) <= 1;
    });

  await page.goto(compareUrl);
  await expect(compareTree).toBeVisible();
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAccessibleName("Hide review side panel");

  await page.goto(`${compareUrl}&file=example.rs`);
  await expect(page.locator("caffold-diff-viewer")).toContainText("new compare");
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(compareTree).toBeHidden();
  await expect(toggle).toHaveAccessibleName("Show review side panel");
  expect(await viewerFills(compare)).toBe(true);
  expect(await stored("git-compare")).toBe("true");

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}&file=example.rs`);
  await expect(page.locator(".git-mode-log caffold-diff-viewer")).toContainText("new commit");
  await expect(commitTree).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(commitTree).toBeHidden();
  expect(await viewerFills(commit)).toBe(true);
  expect(await stored("git-log-commit")).toBe("true");

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}`);
  await expect(commitTree).toBeVisible();
  await expect(toggle).toBeDisabled();

  await page.goto(`${compareUrl}&file=example.rs`);
  await expect(page.locator("caffold-diff-viewer")).toContainText("new compare");
  await expect(compareTree).toBeHidden();
  await toggle.click();
  await expect(compareTree).toBeVisible();
  expect(await stored("git-compare")).toBe("false");
  expect(await stored("git-log-commit")).toBe("true");
});

test("rereads an open commit file at the same commit when a ref moves", { tag: "@server-changes" }, async ({ page }) => {
  const counts = await installTaskGitFixture(page);
  const url = `/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}&file=example.rs`;
  await page.goto(url);
  const commit = page.locator("caffold-git-log-commit-page");
  await expect(commit.locator("caffold-diff-viewer")).toContainText("new commit");
  await expect(commit.getByRole("button", { name: /^Refresh/ })).toHaveCount(0);
  const previousReads = counts.commit;

  const rereadDiff = page.waitForResponse("**/api/git/commit-diff?*");
  await emitRefsChanged(page, 2);
  const response = await rereadDiff;

  expect(new URL(response.url()).searchParams.get("sha")).toBe(COMMIT.sha);
  expect(counts.commit).toBe(previousReads + 1);
  expect(counts.fetch).toBe(0);
  await expect(page).toHaveURL(url);
});

test("navigates Compare files and Log commits with deterministic domain Back", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installTaskGitFixture(page, [taskRecord()], { logTotalPages: 2 });
  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`,
  );

  await waitForActionHintTarget(
    page,
    /Show compare diff for example\.rs$/,
  );
  await enterActionHints(page);
  await page.locator(".task-list-scroll").evaluate((scroller) => {
    scroller.dispatchEvent(new Event("scroll"));
  });
  await expect(actionHintDialog(page)).toBeVisible();
  await page.keyboard.press("Escape");

  await activateActionHint(page, /Show compare diff for example\.rs$/);
  await expect(page).toHaveURL(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview&file=example.rs`,
  );
  await expect(page.locator("caffold-diff-viewer")).toContainText("new compare");
  await page.reload();
  await expect(page.locator("caffold-diff-viewer")).toContainText("new compare");

  // A phone's open file leads the screen without the Task header; its Back
  // returns to the list, under the header again.
  if (testInfo.project.name === "phone") {
    await page.getByRole("button", { name: "Back to compare" }).click();
    await expect(page).toHaveURL(
      `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`,
    );
  }

  await chooseGitTool(page, "Log");
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/log`);
  await page.reload();
  const logPage = page.locator("caffold-git-log-list-page");
  const logHeader = logPage.locator(".log-list-panel > header");
  await expect(logPage).toContainText(COMMIT.subject);
  await expect(page.locator("caffold-task-git-layout .task-git-surface > header")).toHaveCount(0);
  await expect(logHeader.locator("h2")).toHaveText("Log");
  const logCount = logHeader.locator(".log-list-count");
  const logBranch = logHeader.locator(".log-list-branch");
  const logRelationship = logHeader.locator(".log-list-relationship");
  await expect(logCount).toHaveText("2 commits");
  await expect(logBranch).toHaveText("feature/review");
  await expect(logBranch).toHaveAttribute("title", "feature/review");
  await expect(logRelationship).toBeHidden();
  await expect(
    logHeader.getByRole("button", { name: "Fetch remote default branch" }),
  ).toHaveClass(/log-fetch-button/);

  // The title over the branch, the count at the end of the title's line, and
  // Fetch's drawn square at the heading's end, as Compare's heading stands.
  const logHeaderGeometry = await logHeader.evaluate((header) => {
    const box = (selector) => header.querySelector(selector).getBoundingClientRect();
    const fetch = header.querySelector(".log-fetch-button");
    const fetchBox = fetch.getBoundingClientRect();
    const drawnRight = fetchBox.right - Number.parseFloat(getComputedStyle(fetch, "::before").right);
    const bounds = header.getBoundingClientRect();
    const paddingRight = Number.parseFloat(getComputedStyle(header).paddingRight);
    return {
      branchClipped: header.querySelector(".log-list-branch").scrollWidth >
        header.querySelector(".log-list-branch").clientWidth,
      branchBelowTitle: box(".log-list-branch").top >= box("h2").bottom - 1,
      countBesideTitle: Math.abs(box(".log-list-count").top - box("h2").top) <= 2,
      fetchAfterCount: fetchBox.left >= box(".log-list-count").right,
      fetchAtTrailingEdge: Math.abs(bounds.right - paddingRight - drawnRight) <= 1,
      noHorizontalOverflow: header.scrollWidth <= header.clientWidth,
    };
  });
  expect(logHeaderGeometry).toEqual({
    branchClipped: false,
    branchBelowTitle: true,
    countBesideTitle: true,
    fetchAfterCount: true,
    fetchAtTrailingEdge: true,
    noHorizontalOverflow: true,
  });

  await activateActionHint(page, /Older page$/);
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/log?page=2`);
  await activateActionHint(page, /Newest page$/);
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/log`);
  await expect(
    logPage.getByRole("button", { name: "Newest page" }),
  ).toBeDisabled();

  await activateActionHint(
    page,
    new RegExp(`Open commit diff for ${COMMIT.shortSha} ${COMMIT.subject}$`),
  );
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}`);
  await page.reload();
  const commitHeader = page.locator("caffold-commit-changes-tree .commit-tree-panel > header");
  await expect(commitHeader.locator("h2")).toHaveText("Commit");
  await expect(commitHeader.locator(".commit-tree-summary")).toHaveText(
    `${COMMIT.shortSha} ${COMMIT.subject}`,
  );
  await expect(
    page.locator("caffold-task-git-layout").getByRole("heading", { name: "Commit", exact: true }),
  ).toHaveCount(1);
  // The screen has one Back to log: the commit heading's beside the Task
  // list, the workspace's at the top without it.
  const backToLog = page.getByRole("button", { name: "Back to log" });
  await expect(backToLog).toHaveCount(1);
  await expect(backToLog).toBeVisible();
  if (testInfo.project.name === "phone") {
    await expect(backToLog).toHaveClass(/task-workspace-back/);
  } else {
    await expect(commitHeader.locator(".commit-tree-back-icon")).toBeVisible();
  }

  const commitFile = page.getByRole("button", {
    name: "Show commit diff for example.rs",
  });
  const commitFileUrl = `/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}&file=example.rs`;
  await expect(commitFile).toBeVisible();
  await activateActionHint(page, /Show commit diff for example\.rs$/);
  await expect(page).toHaveURL(commitFileUrl);
  const commitDiff = page.locator(".git-mode-log caffold-diff-viewer");
  await expect(commitDiff).toContainText("new commit");
  await page.reload();
  await expect(commitDiff).toContainText("new commit");

  await activateActionHintIntoPopover(page, /Show details for example\.rs$/);
  const fileViewer = page.locator(
    ".git-mode-log caffold-review-file-viewer:not([hidden])",
  );
  const detailsPopover = fileViewer.locator(".file-details-popover");
  await expect(detailsPopover).toBeVisible();
  // A commit diff is not the file on disk, so there is nothing to download;
  // the folder's line unfolds the paths.
  const detailsHints = popoverActionHintDialog(page);
  await expect(detailsHints.getByRole("button", { name: / — Show paths$/ })).toBeVisible();
  await expect(detailsHints.getByRole("button", { name: / — Download$/ })).toHaveCount(0);
  await expect(detailsPopover.locator(".file-details-action")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(detailsHints).toBeHidden();
  // Details with actions close with the keyboard session.
  await expect(detailsPopover).toBeHidden();

  // A phone's open file leads the screen, with no Conversation in sight.
  if (testInfo.project.name !== "phone") {
    await fileViewer.locator(".file-details-button").click();
    await expect(detailsPopover).toBeVisible();
    await page.getByRole("button", { name: "Conversation", exact: true }).click();
    await expect(page).toHaveURL(`/tasks/${THREAD_ID}`);
    await expect(detailsPopover).toBeHidden();
    await page.goBack();
    await expect(page).toHaveURL("/");
    await page.goto(commitFileUrl);
    await expect(commitDiff).toContainText("new commit");
  }

  const fileBack = page.getByRole("button", { name: "Back to commit" });
  if (await fileBack.isVisible()) {
    await expect(fileBack).toHaveAttribute("data-close-mode", "back");
    await activateActionHint(page, /Back to commit$/);
  } else {
    await page.goBack();
  }
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}`);
  const back = page.getByRole("button", { name: "Back to log" });
  await expect(back).toBeVisible();
  await activateActionHint(page, /Back to log$/);
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/log`);
  await expect(page.locator("caffold-git-log-list-page")).toBeVisible();
});

test("keeps long Log metadata inside the two-row header", { tag: "@all-viewports" }, async ({ page }) => {
  const longBranch =
    "feature/git-log-remote-status-with-an-inconveniently-long-local-branch-name";
  const longRemoteBranch =
    "release/remote-default-with-an-inconveniently-long-branch-name";
  const counts = await installTaskGitFixture(page);
  counts.repository.branch = longBranch;
  counts.fetchBranch = longRemoteBranch;
  await page.goto(`/tasks/${THREAD_ID}/git/log`);

  const header = page.locator("caffold-git-log-list-page .log-list-panel > header");
  const branch = header.locator(".log-list-branch");
  const relationship = header.locator(".log-list-relationship");
  await expect(branch).toHaveText(longBranch);
  await expect(branch).toHaveAttribute("title", longBranch);
  await header.getByRole("button", { name: "Fetch remote default branch" }).click();
  await expect(relationship).toHaveText(
    `3 ahead, 2 behind ${longRemoteBranch}`,
  );

  // Both shorten on the line under the title and count, and neither takes
  // the other's half.
  const geometry = await header.evaluate((element) => {
    const box = (selector) => element.querySelector(selector).getBoundingClientRect();
    const shortened = (selector) => {
      const text = element.querySelector(selector);
      return text.scrollWidth > text.clientWidth;
    };
    const bounds = element.getBoundingClientRect();
    return {
      noHorizontalOverflow: element.scrollWidth <= element.clientWidth,
      rowsSeparated:
        box(".log-list-branch").top >= box("h2").bottom - 1 &&
        box(".log-list-relationship").top >= box(".log-list-count").bottom - 1,
      metadataWithinHeader:
        box(".log-list-branch").right <= box(".log-list-relationship").left + 1 &&
        box(".log-list-relationship").right <= box(".log-fetch-button").left + 1,
      branchShortened: shortened(".log-list-branch"),
      relationshipShortened: shortened(".log-list-relationship"),
      branchKeepsHalf: box(".log-list-branch").width >= bounds.width / 3,
    };
  });
  expect(geometry).toEqual({
    noHorizontalOverflow: true,
    rowsSeparated: true,
    metadataWithinHeader: true,
    branchShortened: true,
    relationshipShortened: true,
    branchKeepsHalf: true,
  });
});

test("fetches remote Log status only on explicit request and retains settled status on re-entry", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const counts = await installTaskGitFixture(page);
  await page.goto(`/tasks/${THREAD_ID}/git/log`);

  const layout = page.locator("caffold-task-git-layout");
  const count = layout.locator(".log-list-count");
  const branch = layout.locator(".log-list-branch");
  const relationship = layout.locator(".log-list-relationship");
  const fetch = layout.locator(".log-fetch-button");
  await expect(count).toHaveText("1 commit");
  await expect(branch).toHaveText("feature/review");
  await expect(relationship).toBeHidden();
  await expect(fetch).toHaveAccessibleName("Fetch remote default branch");
  expect(counts.fetch).toBe(0);

  await fetch.click();
  await expect(count).toHaveText("1 commit");
  await expect(branch).toHaveText("feature/review");
  await expect(relationship).toHaveText("3 ahead, 2 behind main");
  if (testInfo.project.name === "foldable") {
    await captureReviewScreenshot(page, testInfo, "tasks-git-log-remote-status");
  }
  await expect(
    layout.getByRole("button", { name: "Fetch origin/main again" }),
  ).toBeEnabled();
  expect(counts.fetch).toBe(1);
  expect(counts.log).toBe(1);

  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await chooseGitTool(page, "Log");
  await expect(count).toHaveText("1 commit");
  await expect(branch).toHaveText("feature/review");
  await expect(relationship).toHaveText("3 ahead, 2 behind main");
  await expect(
    layout.getByRole("button", { name: "Fetch origin/main again" }),
  ).toBeEnabled();
  expect(counts.fetch).toBe(1);
});

test("keeps an in-flight Fetch isolated across Git route re-entry", { tag: "@all-viewports" }, async ({ page }) => {
  const counts = await installTaskGitFixture(page);
  await page.goto(`/tasks/${THREAD_ID}/git/log`);

  const layout = page.locator("caffold-task-git-layout");
  const fetch = layout.locator(".log-fetch-button");
  const relationship = layout.locator(".log-list-relationship");
  await fetch.click();
  await expect(relationship).toHaveText("3 ahead, 2 behind main");

  let releaseFetch;
  counts.fetchWait = new Promise((resolve) => {
    releaseFetch = resolve;
  });
  await layout.getByRole("button", { name: "Fetch origin/main again" }).click();
  await expect(
    layout.getByRole("button", { name: "Fetching remote default branch" }),
  ).toBeDisabled();
  await expect.poll(() =>
    page.evaluate(() =>
      window.__taskGitWatchSources.filter(
        (source) => source.url.includes("/api/watch") && source.readyState !== 2,
      ).length
    )
  ).toBe(1);
  await expect(fetch).toHaveClass(/is-fetching/);
  const fetchIcon = fetch.locator(".log-fetch-icon");
  await expect(fetchIcon).toBeVisible();
  const animation = await fetchIcon.evaluate(async (icon) => {
    const style = getComputedStyle(icon);
    const animationName = style.animationName;
    const before = style.transform;
    await new Promise((resolve) => window.setTimeout(resolve, 120));
    const after = getComputedStyle(icon).transform;
    return { animationName, before, after };
  });
  expect(animation.animationName).toBe("caffold-busy-spin");
  expect(animation.after).not.toBe(animation.before);

  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await chooseGitTool(page, "Log");
  await expect(relationship).toHaveText("3 ahead, 2 behind main");
  releaseFetch();
  await expect.poll(() => counts.fetchCompleted).toBe(2);
  await expect.poll(() =>
    page.evaluate(() =>
      window.__taskGitWatchSources.filter(
        (source) => source.url.includes("/api/watch") && source.readyState !== 2,
      ).length
    )
  ).toBe(1);
  await expect(relationship).toHaveText("3 ahead, 2 behind main");
  await expect(
    layout.getByRole("button", { name: "Fetch origin/main again" }),
  ).toBeEnabled();
});

test("clears fetched relationship when the local branch changes", { tag: "@server-changes" }, async ({ page }) => {
  const counts = await installTaskGitFixture(page);
  await page.goto(`/tasks/${THREAD_ID}/git/log`);

  const layout = page.locator("caffold-task-git-layout");
  const fetch = layout.locator(".log-fetch-button");
  const branch = layout.locator(".log-list-branch");
  const relationship = layout.locator(".log-list-relationship");
  await fetch.click();
  await expect(relationship).toHaveText("3 ahead, 2 behind main");

  counts.repository.branch = "feature/next";
  await emitRefsChanged(page, 2);
  await expect(branch).toHaveText("feature/next");
  await expect(relationship).toBeHidden();
  await expect(fetch).toHaveAccessibleName("Fetch remote default branch");
});

test("connects the Fetch control to the actual backend Git boundary", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const scenario = createFetchScenario(testInfo.project.name);
  const task = taskRecord(THREAD_ID, {
    rootPath: scenario.rootPath,
    branch: "feature/review",
  });
  try {
    await installTaskGitFixture(page, [task], {
      rootPath: scenario.rootPath,
      branch: "feature/review",
      mockFetch: false,
    });
    await page.goto(`/tasks/${THREAD_ID}/git/log`);

    const layout = page.locator("caffold-task-git-layout");
    await layout.getByRole("button", { name: "Fetch remote default branch" }).click();
    await expect(layout.locator(".log-list-relationship")).toHaveText(
      "1 ahead, 1 behind main",
    );
    await expect(
      layout.getByRole("button", { name: "Fetch origin/main again" }),
    ).toBeEnabled();
    expect(gitOutput(scenario.local, ["rev-parse", "origin/main"])).toBe(
      gitOutput(scenario.seed, ["rev-parse", "main"]),
    );
  } finally {
    await page.goto("about:blank");
    rmSync(scenario.root, { recursive: true, force: true });
  }
});

test("colors a Compare diff from the repository's whole files", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const scenario = createSyntaxScenario(testInfo.project.name);
  try {
    await installTaskGitFixture(
      page,
      [taskRecord(THREAD_ID, { rootPath: scenario.rootPath, branch: "feature" })],
      { rootPath: scenario.rootPath, branch: "feature", mockGit: false },
    );
    await page.goto(`/tasks/${THREAD_ID}/git/compare?base=main&head=feature&file=example.js`);

    await expectSyntaxScenarioColors(
      page.locator("caffold-git-compare-page caffold-review-file-viewer:not([hidden]) caffold-diff-viewer"),
    );
  } finally {
    await page.goto("about:blank");
    rmSync(scenario.root, { recursive: true, force: true });
  }
});

test("colors a commit diff from the repository's whole files", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const scenario = createSyntaxScenario(testInfo.project.name);
  try {
    await installTaskGitFixture(
      page,
      [taskRecord(THREAD_ID, { rootPath: scenario.rootPath, branch: "feature" })],
      { rootPath: scenario.rootPath, branch: "feature", mockGit: false },
    );
    await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${scenario.sha}&file=example.js`);

    await expectSyntaxScenarioColors(
      page.locator("caffold-git-log-commit-page caffold-review-file-viewer:not([hidden]) caffold-diff-viewer"),
    );
  } finally {
    await page.goto("about:blank");
    rmSync(scenario.root, { recursive: true, force: true });
  }
});

// A change in the middle of a block comment, so the diff's hunk starts inside
// the comment, and a change to the code after it.
function createSyntaxScenario(projectName) {
  const root = mkdtempSync(resolve(FIXTURE_HOME, `.git-syntax-${projectName}-`));
  const repo = resolve(root, "repo");
  mkdirSync(repo);
  const comment = Array.from({ length: 12 }, (_, index) => ` * line ${index + 1}\n`).join("");
  const original = `/**\n${comment} */\nexport const answer = 1;\n`;

  git(repo, ["init"]);
  writeFileSync(resolve(repo, "example.js"), original);
  git(repo, ["add", "example.js"]);
  gitCommit(repo, "Add example");
  git(repo, ["branch", "-M", "main"]);

  git(repo, ["checkout", "-b", "feature"]);
  writeFileSync(
    resolve(repo, "example.js"),
    original.replace(" * line 9\n", " * line nine\n").replace("answer = 1", "answer = 2"),
  );
  git(repo, ["add", "example.js"]);
  gitCommit(repo, "Revise example");
  return {
    root,
    rootPath: relative(FIXTURE_HOME, repo).split("\\").join("/"),
    sha: execFileSync("git", ["-C", repo, "rev-parse", "HEAD"]).toString().trim(),
  };
}

async function expectSyntaxScenarioColors(diffViewer) {
  await expect(diffViewer).toContainText("line nine");
  const rows = await diffViewer.locator(".diff-row").evaluateAll((elements) =>
    elements.map((row) => ({
      type: row.className.match(/diff-row-(\w+)/)[1],
      text: row.querySelector(".diff-code").textContent,
      colors: [...row.querySelectorAll(".diff-code span")].map((span) => [
        span.className,
        span.textContent,
      ]),
    })),
  );

  const commentRows = rows.filter(({ text }) => text.startsWith(" * line"));
  expect(commentRows.map(({ type, text }) => `${type} ${text}`)).toEqual([
    "context  * line 6",
    "context  * line 7",
    "context  * line 8",
    "removed  * line 9",
    "added  * line nine",
    "context  * line 10",
    "context  * line 11",
    "context  * line 12",
  ]);
  for (const { text, colors } of commentRows) {
    expect(colors).toEqual([["syntax-comment", text]]);
  }
  const added = rows.find(({ type, text }) => type === "added" && text.includes("answer"));
  expect(added.colors).toContainEqual(["syntax-keyword", "export"]);
  expect(added.colors).toContainEqual(["syntax-keyword", "const"]);
  expect(rows.filter(({ type }) => type === "hunk").every(({ colors }) => colors.length === 0))
    .toBe(true);
}

test("exposes every Git fetch failure through the native Fetch tooltip", { tag: "@server-changes" }, async ({ page }) => {
  const counts = await installTaskGitFixture(page);
  await page.goto(`/tasks/${THREAD_ID}/git/log`);

  const layout = page.locator("caffold-task-git-layout");
  const fetch = layout.locator(".log-fetch-button");
  const relationship = layout.locator(".log-list-relationship");
  for (const failure of FETCH_FAILURES) {
    counts.fetchError = failure;
    await fetch.click();
    const tooltip = `Fetch failed. ${failure.message}`;
    await expect(relationship).toHaveText("Remote unavailable");
    await expect(fetch).toHaveClass(/is-error/);
    await expect(fetch).toHaveAttribute("title", tooltip);
    await expect(fetch).toHaveAccessibleName(tooltip);
  }
});

test("deactivates and rebinds the shared Git child when the selected Task changes", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  const other = taskRecord("thread_task_git_other");
  await installTaskGitFixture(page, [taskRecord(), other]);
  await page.goto(`/tasks/${THREAD_ID}/git/log`);
  const layout = page.locator("caffold-task-git-layout");
  await expect(layout).toBeVisible();
  await layout.evaluate((element) => {
    element.dataset.testIdentity = "first-task";
  });

  const otherTask = page.locator(`.task-row[data-task-id="${other.taskId}"]`);
  if (testInfo.project.name === "phone") {
    await page.getByRole("button", { name: "Back to tasks" }).click();
    await expect(page).toHaveURL("/");
  }
  await expect(otherTask).toBeVisible();
  await otherTask.click();
  await expect(page).toHaveURL(`/tasks/${other.taskId}`);
  await expect(layout).toBeHidden();
  await expect(layout).not.toHaveAttribute("data-active", "true");
});

test("stops an older Compare activation before it opens a file after a Log route wins", { tag: "@server-changes" }, async ({
  page,
}) => {
  const counts = await installTaskGitFixture(page);
  await page.unroute(/\/api\/git\/compare(?:\?|$)/);
  const pendingCompare = [];
  await page.route(/\/api\/git\/compare(?:\?|$)/, (route) => {
    counts.compare += 1;
    pendingCompare.push(route);
  });

  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview&file=example.rs`,
  );
  await expect.poll(() => pendingCompare.length).toBe(1);
  await chooseGitTool(page, "Log");
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/git/log`);
  await expect(page.locator("caffold-git-log-list-page")).toContainText(COMMIT.subject);

  await pendingCompare[0].fulfill({
    json: {
      repository: { rootPath: ROOT_PATH, branch: "feature/review", dirty: false },
      baseRef: "origin/main",
      headRef: "feature/review",
      additions: 2,
      deletions: 1,
      files: [{ path: "src/example.rs", repoRelativePath: "example.rs", status: "M" }],
    },
  });
  await page.waitForTimeout(100);
  expect(counts.compareDiff).toBe(0);
  await expect(page.locator("caffold-task-git-layout")).toHaveAttribute(
    "data-git-mode",
    "log",
  );
});

function singleCommitLog(rootPath, subject) {
  return {
    repository: { rootPath, branch: "feature/review", dirty: false },
    commits: [{ ...COMMIT, subject }],
    page: 1,
    perPage: 50,
    totalCommits: 1,
    totalPages: 1,
    hasPrevious: false,
    hasNext: false,
  };
}

// Git rereads the open mode when a ref moves, which its refs watch reports.
async function emitRefsChanged(page, revision) {
  await page.evaluate(({ key, revision }) => {
    const source = window[key].find(
      (candidate) => candidate.channel === "watch" && candidate.readyState !== 2,
    );
    if (!source) {
      throw new Error("Missing the Git refs watch");
    }
    source.emit("change", {
      revision,
      paths: [],
      gitStatusChanged: false,
      gitRefsChanged: true,
      overflow: false,
    });
  }, { key: GIT_WATCH_REGISTRY_KEY, revision });
}

async function emitGitTaskEvent(page, revision) {
  await page.evaluate(({ taskId, revision }) => {
    const source = window.__taskGitWatchSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${taskId}/stream`),
    );
    if (!source) {
      throw new Error(`Missing detail stream for ${taskId}`);
    }
    source.emit("task-event", {
      taskId,
      revision,
      eventRevision: revision,
      event: {
        id: `event_git_domain_render_${revision}`,
        taskId,
        type: "assistant_message",
        payload: { text: `Unrelated Task update ${revision}` },
      },
    });
  }, { taskId: THREAD_ID, revision });
}

function createFetchScenario(projectName) {
  const root = mkdtempSync(resolve(FIXTURE_HOME, `.git-fetch-${projectName}-`));
  const seed = resolve(root, "seed");
  const remote = resolve(root, "remote.git");
  const local = resolve(root, "local");
  mkdirSync(seed);
  mkdirSync(remote);

  git(seed, ["init"]);
  writeFileSync(resolve(seed, "base.txt"), "base\n");
  git(seed, ["add", "base.txt"]);
  gitCommit(seed, "Add base");
  git(seed, ["branch", "-M", "main"]);

  git(remote, ["init", "--bare"]);
  git(remote, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  git(seed, ["remote", "add", "origin", remote]);
  git(seed, ["push", "origin", "main"]);

  git(root, ["clone", remote, local]);
  git(local, ["checkout", "-b", "feature/review"]);
  writeFileSync(resolve(local, "feature.txt"), "feature\n");
  git(local, ["add", "feature.txt"]);
  gitCommit(local, "Add feature");

  writeFileSync(resolve(seed, "remote.txt"), "remote\n");
  git(seed, ["add", "remote.txt"]);
  gitCommit(seed, "Advance main");
  git(seed, ["push", "origin", "main"]);
  return {
    root,
    seed,
    local,
    rootPath: relative(FIXTURE_HOME, local).split("\\").join("/"),
  };
}

function git(path, args) {
  execFileSync("git", ["-C", path, ...args], { stdio: "pipe" });
}

function gitCommit(path, message) {
  git(path, [
    "-c",
    "user.name=Caffold Test",
    "-c",
    "user.email=caffold@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    message,
  ]);
}

function gitOutput(path, args) {
  return execFileSync("git", ["-C", path, ...args], { encoding: "utf8" }).trim();
}

test("opens a picture's change as Visual in Commit and Compare, and offers Diff or Visual for SVG", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskGitFixture(page);
  const repository = { rootPath: ROOT_PATH, branch: "feature/review", dirty: false };
  const files = [
    { path: "src/example.rs", repoRelativePath: "example.rs", status: "M" },
    { path: "src/picture.png", repoRelativePath: "picture.png", status: "M" },
    { path: "src/logo.svg", repoRelativePath: "logo.svg", status: "M" },
  ];
  const blobs = {
    ["1".repeat(40)]: ["image/png", pngBytes(24, 16, () => [37, 99, 235, 255])],
    ["2".repeat(40)]: ["image/png", pngBytes(24, 16, () => [22, 163, 74, 255])],
    ["3".repeat(40)]: [
      "image/svg+xml",
      '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="10"><rect width="30" height="10"/></svg>',
    ],
  };

  const versions = (file) => ({
    repository,
    path: file,
    repoRelativePath: file.replace(/^src\//, ""),
    before: { source: "blob", oid: (file.endsWith(".svg") ? "3" : "1").repeat(40) },
    after: { source: "blob", oid: (file.endsWith(".svg") ? "3" : "2").repeat(40) },
  });

  const requested = [];
  await page.route(/\/api\/git\/commit(?:\?|$)/, (route) =>
    route.fulfill({
      json: { repository, commit: COMMIT, additions: 1, deletions: 1, files },
    }),
  );
  await page.route(/\/api\/git\/compare(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        baseRef: "origin/main",
        headRef: "feature/review",
        files,
        additions: 1,
        deletions: 1,
      },
    }),
  );
  await page.route(/\/api\/git\/commit-diff(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        path: new URL(route.request().url()).searchParams.get("file"),
        kind: `commit ${COMMIT.shortSha}`,
        additions: 1,
        deletions: 1,
        diff: "@@ -1 +1 @@\n-<rect width=\"20\"/>\n+<rect width=\"30\"/>",
      },
    }),
  );
  await page.route(/\/api\/git\/(commit|compare)-diff-versions(?:\?|$)/, (route) => {
    const address = new URL(route.request().url());
    requested.push(`${address.pathname} ${address.searchParams.get("file")}`);
    return route.fulfill({ json: versions(address.searchParams.get("file")) });
  });
  await page.route(/\/api\/git\/blob(?:\?|$)/, (route) => {
    const [contentType, body] = blobs[new URL(route.request().url()).searchParams.get("oid")];
    return route.fulfill({ contentType, body });
  });

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}&file=picture.png`);
  const commitViewer = page.locator("caffold-git-log-commit-page caffold-review-file-viewer");
  await expectDrawnPicture(commitViewer.locator('caffold-visual-diff figure[data-side="before"] img'));
  await expectDrawnPicture(commitViewer.locator('caffold-visual-diff figure[data-side="after"] img'));
  await expect(commitViewer.locator(".viewer-change-control")).toHaveCount(0);
  // The comparison row is as tall as the viewer's header.
  const [headerBox, barBox] = [
    await commitViewer.locator(".viewer-panel > header").boundingBox(),
    await commitViewer.locator("caffold-visual-diff .visual-bar").boundingBox(),
  ];
  expect(Math.abs(barBox.height - headerBox.height)).toBeLessThan(0.5);

  await page
    .locator('caffold-commit-changes-tree button[data-file-tree-path="src/logo.svg"]')
    .click();
  // SVG has both, so it opens the way the picture before it was shown.
  const change = commitViewer.locator(".viewer-change-control");
  await expect(change.getByRole("button")).toHaveText(["Diff", "Visual"]);
  // What the Lucide stub draws for FileDiff and Images.
  await expect(change.locator('button[data-segmented-value="diff"] svg path[d="M9 10h6"]')).toHaveCount(1);
  await expect(change.locator('button[data-segmented-value="visual"] svg rect[x="8"][y="2"]')).toHaveCount(1);
  await expect(change.getByRole("button", { name: "Visual" })).toHaveAttribute("aria-pressed", "true");
  await expectDrawnPicture(commitViewer.locator('caffold-visual-diff figure[data-side="after"] img'));
  await change.getByRole("button", { name: "Diff" }).click();
  await expect(change.getByRole("button", { name: "Diff" })).toHaveAttribute("aria-pressed", "true");
  await expect(commitViewer.locator("caffold-diff-viewer")).toContainText('<rect width="30"/>');

  await page
    .locator('caffold-commit-changes-tree button[data-file-tree-path="src/example.rs"]')
    .click();
  await expect(commitViewer.locator("caffold-diff-viewer")).toBeVisible();
  await expect(commitViewer.locator(".viewer-change-control")).toHaveCount(0);

  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview&file=picture.png`,
  );
  const compareViewer = page.locator("caffold-git-compare-page caffold-review-file-viewer");
  await expectDrawnPicture(compareViewer.locator('caffold-visual-diff figure[data-side="after"] img'));
  await expect(compareViewer.locator(".viewer-change-control")).toHaveCount(0);
  expect(requested).toEqual([
    "/api/git/commit-diff-versions src/picture.png",
    "/api/git/commit-diff-versions src/logo.svg",
    "/api/git/compare-diff-versions src/picture.png",
  ]);
});

test("starts a phone's second heading row in a commit with Diff and Visual under Back, and the way to compare under them", { tag: "@phone" }, async ({
  page,
}) => {
  await installTaskGitFixture(page);
  const repository = { rootPath: ROOT_PATH, branch: "feature/review", dirty: false };
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="10"><rect width="30" height="10"/></svg>';
  await page.route(/\/api\/git\/commit(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        commit: COMMIT,
        additions: 1,
        deletions: 1,
        files: [{ path: "src/logo.svg", repoRelativePath: "logo.svg", status: "M" }],
      },
    }),
  );
  await page.route(/\/api\/git\/commit-diff(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        path: "src/logo.svg",
        kind: `commit ${COMMIT.shortSha}`,
        additions: 1,
        deletions: 1,
        diff: "@@ -1 +1 @@\n-<rect width=\"20\"/>\n+<rect width=\"30\"/>",
      },
    }),
  );
  await page.route(/\/api\/git\/commit-diff-versions(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        path: "src/logo.svg",
        repoRelativePath: "logo.svg",
        before: { source: "blob", oid: "3".repeat(40) },
        after: { source: "blob", oid: "3".repeat(40) },
      },
    }),
  );
  await page.route(/\/api\/git\/blob(?:\?|$)/, (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: svg }),
  );

  await page.goto(`/tasks/${THREAD_ID}/git/log?sha=${COMMIT.sha}&file=logo.svg`);
  const viewer = page.locator("caffold-git-log-commit-page caffold-review-file-viewer");
  const change = viewer.locator(".viewer-change-control");
  await expect(change.getByRole("button")).toHaveText(["Diff", "Visual"]);
  const rows = await viewer.evaluate((element) => {
    const header = element.shadowRoot.querySelector(".viewer-header");
    const box = (node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    };
    return {
      width: window.innerWidth,
      back: box(header.querySelector(".viewer-close-button svg")),
      change: box(header.querySelector(".viewer-change-control")),
      details: box(
        header.querySelector("caffold-file-details").shadowRoot.querySelector(".file-details-button svg"),
      ),
    };
  });
  // Diff and Visual start the second row on the edge line Back's icon stands
  // on, and the file's buttons end it on the same line from the other side.
  expect(Math.abs(rows.change.left - rows.back.left)).toBeLessThan(1);
  expect(rows.change.top).toBeGreaterThanOrEqual(rows.back.bottom);
  expect(rows.change.right).toBeLessThan(rows.details.left);
  expect(Math.abs(rows.width - rows.details.right - rows.back.left)).toBeLessThan(1);

  await change.getByRole("button", { name: "Visual" }).click();
  const modes = viewer.locator("caffold-visual-diff caffold-segmented-control");
  await expect(modes).toBeVisible();
  const [changeBox, modesBox] = [await change.boundingBox(), await modes.boundingBox()];
  expect(Math.abs(modesBox.x - changeBox.x)).toBeLessThan(1);
});

async function expectDrawnPicture(image) {
  await expect(image).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => image.evaluate((element) => element.complete && element.naturalWidth)).toBeGreaterThan(0);
}

test("wraps the Compare diff it keeps hidden when Wrap is turned on in a commit", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskGitFixture(page, [taskRecord()], { longDiff: true });
  await page.goto(
    `/tasks/${THREAD_ID}/git/compare?base=origin%2Fmain&head=feature%2Freview`,
  );
  await page
    .locator('caffold-git-compare-page button[data-file-tree-path="src/example.rs"]')
    .click();
  const compareViewer = page.locator(
    "caffold-git-compare-page caffold-review-file-viewer:not([hidden])",
  );
  const compareDiff = compareViewer.locator("caffold-diff-viewer");
  await expect(compareDiff.locator(".diff-row").first()).toBeVisible();
  await expect(compareDiff).not.toHaveAttribute("wrap", "");
  // Even without a choice of representation, Wrap precedes File details.
  await expect(compareViewer.locator(".viewer-change-control")).toHaveCount(0);
  await expect(
    compareViewer.locator(".viewer-wrap-button + caffold-file-details:last-child"),
  ).toBeVisible();

  await chooseGitTool(page, "Log");
  await page
    .getByRole("button", { name: new RegExp(`^Open commit diff for ${COMMIT.shortSha}`) })
    .click();
  await page.getByRole("button", { name: "Show commit diff for example.rs" }).click();
  const commitViewer = page.locator(
    ".git-mode-log caffold-review-file-viewer:not([hidden])",
  );
  await expect(commitViewer.locator("caffold-diff-viewer")).toContainText("new commit");
  await commitViewer.getByRole("button", { name: "Wrap code lines" }).click();
  await expect(commitViewer.locator("caffold-diff-viewer")).toHaveAttribute("wrap", "");
  await expect(compareDiff).toBeHidden();
  await expect(compareDiff).toHaveAttribute("wrap", "");

  // Compare opens without a file again, in the same viewer.
  await chooseGitTool(page, "Compare");
  await page
    .locator('caffold-git-compare-page button[data-file-tree-path="src/example.rs"]')
    .click();
  await expect(compareDiff).toBeVisible();
  await expect(compareDiff).toHaveAttribute("wrap", "");
  await expect(compareViewer.getByRole("button", { name: "Stop wrapping code lines" }))
    .toHaveAttribute("aria-pressed", "true");
});
