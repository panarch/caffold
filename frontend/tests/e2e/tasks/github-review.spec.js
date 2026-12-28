import { expect, test } from "@playwright/test";
import {
  actionHintBadgePresentation,
  actionHintDialog,
  activateActionHint,
  activateActionHintIntoPopover,
  enterActionHints,
  popoverActionHintDialog,
  waitForActionHintTarget,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { importPageModule } from "../support/page-modules.js";
import { TASK_PERMISSION_FIXTURE } from "../support/task-api-fixture.js";
import { expectDomainBackChrome } from "../support/domain-header.js";
import { elementHandles } from "../support/element-handles.js";
import { focusLook, pointerHovers } from "../support/focus-look.js";
import {
  AGENT_MODELS_FIXTURE,
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  createdTaskResponse,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";
import { AGENT_MODELS_ROUTE, fulfillAgentModels } from "../support/agent-catalog-fixture.js";
import { formDialogWindow } from "../support/form-dialog.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

const THREAD_ID = "thread_linked_worktree_github";
const WORKTREE_ROOT = "Users/taehoon/.codex/worktrees/4ce7/gluesql";
const PULL_FILE_PATH = `${WORKTREE_ROOT}/src/review.rs`;
const PULL_ROOT_FILE_PATH = `${WORKTREE_ROOT}/README.md`;
const PULL_BASE_OID = "1111111111111111111111111111111111111111";
const PULL_HEAD_OID = "2222222222222222222222222222222222222222";
const CREATED_THREAD_ID = "thread_github_task_created";
const LONG_GITHUB_NAME_WITH_OWNER =
  "owner-with-a-long-name/repository-with-a-long-name-that-must-stay-inside-the-task-detail-pane";
const CONSTRAINED_MARKDOWN_HTML = `
  <h1>Pane-owned GitHub Markdown</h1>
  <p>Ordinary paragraphs, headings, lists, and inline <code>contentOwnedByTheGitHubMarkdownParagraphEvenWhenTheInlineIdentifierIsLong</code> must reflow inside the Task Detail pane without making the page wider.</p>
  <ul>
    <li>Keep the complete GitHub detail readable in constrained master-detail layouts.</li>
    <li>Leave intrinsically wide content with its own bounded horizontal scrolling.</li>
  </ul>
  <pre><code>const intrinsicallyWideCodeLine = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";</code></pre>
  <table>
    <thead><tr><th>Owner</th><th>Intrinsically wide value</th></tr></thead>
    <tbody><tr><td>GitHub Markdown table</td><td>abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789</td></tr></tbody>
  </table>
`;
const LONG_ISSUE_TITLE =
  "Keep every Task-scoped GitHub Issue title, action, and ordinary Markdown descendant within the actual resizable detail pane";
const LONG_PULL_TITLE =
  "Keep every Task-scoped pull request title and all of its review actions reachable inside the actual resizable detail pane";

function linkedWorktreeTask() {
  const recencyMs = 1_785_700_000_000;
  return {
    id: THREAD_ID,
    taskId: THREAD_ID,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "테스트, 안녕",
    preview: "Linked worktree GitHub review",
    cwd: "Users/taehoon/Workspace/rust/gluesql",
    cwdPath: "Users/taehoon/Workspace/rust/gluesql",
    relativeCwd: "",
    worktree: {
      rootPath: WORKTREE_ROOT,
      branch: "query-plan-limit-offset",
      headSha: "0123456789abcdef0123456789abcdef01234567",
      relativeCwd: "",
      linked: true,
    },
    createdMs: recencyMs,
    updatedMs: recencyMs,
    recencyMs,
    lastEventSummary: "Linked worktree GitHub review",
  };
}

async function installLinkedWorktreeGithubFixture(page, options = {}) {
  await installEventSourceMock(page, {
    registryKey: "__taskGithubEventSources",
    bootstrapFunctionKey: "__taskGithubDetailBootstrap",
  });
  await mockAgentModels(page);
  await page.route(/\/api\/agent\/permissions(?:\?|$)/, (route) =>
    route.fulfill({ json: TASK_PERMISSION_FIXTURE })
  );

  const task = linkedWorktreeTask();
  const repository = {
    rootPath: WORKTREE_ROOT,
    branch: "query-plan-limit-offset",
    dirty: false,
  };
  const github = {
    owner: "gluesql",
    name: "gluesql",
    nameWithOwner: options.githubNameWithOwner ?? "gluesql/gluesql",
    url: "https://github.com/gluesql/gluesql",
  };

  const counts = {
    issues: 0,
    issue: 0,
    pulls: 0,
    pull: 0,
    pullFiles: 0,
    pullFile: 0,
    gitRefs: 0,
    pullHeads: 0,
    taskCreates: 0,
    taskPrompts: 0,
  };
  const requests = {
    pullHeads: [],
    taskCreates: [],
    taskPrompts: [],
  };
  const controls = {
    pullHeadFailure: null,
    pullHeadGate: null,
  };

  const issue = {
    number: 1984,
    title: options.issueTitle ?? "Keep task GitHub lists fresh",
    state: "OPEN",
    author: "panarch",
    labels: [],
    comments: 0,
    body: "Fresh Task-owned Issue detail",
    bodyHtml: options.issueBodyHtml ?? "<p>Fresh Task-owned Issue detail</p>",
    createdAt: "2026-08-07T02:00:00Z",
    updatedAt: "2026-08-07T03:00:00Z",
    url: "https://github.com/gluesql/gluesql/issues/1984",
  };
  const pull = {
    number: 1983,
    title: options.pullTitle ?? "Reject unsupported table function arguments",
    state: "OPEN",
    draft: false,
    author: "kwondo1017",
    labels: [],
    comments: 1,
    reviews: 1,
    commits: 1,
    additions: 2,
    deletions: 1,
    changedFiles: 2,
    baseRefName: "main",
    baseRefOid: PULL_BASE_OID,
    baseRepository: {
      nameWithOwner: "gluesql/gluesql",
      url: "https://github.com/gluesql/gluesql",
    },
    headRefName: options.headRefName ?? "query-plan-limit-offset",
    headRefOid: PULL_HEAD_OID,
    headRepository: options.headRepository ?? {
      nameWithOwner: "gluesql/gluesql",
      url: "https://github.com/gluesql/gluesql",
    },
    body: "Task-owned Pull Request detail",
    bodyHtml: options.pullBodyHtml ?? "<p>Task-owned Pull Request detail</p>",
    createdAt: "2026-08-03T02:00:00Z",
    updatedAt: "2026-08-03T03:00:00Z",
    url: "https://github.com/gluesql/gluesql/pull/1983",
    conversationComments: [{
      author: "maintainer",
      body: "Please preserve the review workflow.",
      bodyHtml: "<p>Please preserve the review workflow.</p>",
      createdAt: "2026-08-03T02:30:00Z",
      updatedAt: "2026-08-03T02:30:00Z",
      url: "https://github.com/gluesql/gluesql/pull/1983#issuecomment-1",
    }],
    reviewComments: [{
      author: "reviewer",
      state: "CHANGES_REQUESTED",
      body: "Use the exact head.",
      bodyHtml: "<p>Use the exact head.</p>",
      submittedAt: "2026-08-03T02:45:00Z",
    }],
    commitSummaries: [],
  };
  const issueRows = [
    {
      number: 1984,
      title: issue.title,
      state: "open",
      author: "panarch",
      labels: [],
      comments: 0,
      updatedAt: "2026-08-07T03:00:00Z",
      url: "https://github.com/gluesql/gluesql/issues/1984",
    },
    ...(options.largeLists
      ? Array.from({ length: 80 }, (_, index) => ({
          number: 2000 + index,
          title: `Scrollable issue ${index + 1}`,
          state: "open",
          author: "panarch",
          labels: [],
          comments: index,
          updatedAt: "2026-08-07T03:00:00Z",
          url: `https://github.com/gluesql/gluesql/issues/${2000 + index}`,
        }))
      : []),
  ];
  const pullRows = [
    {
      number: 1983,
      title: pull.title,
      state: "open",
      draft: false,
      author: "kwondo1017",
      labels: [],
      comments: 4,
      updatedAt: "2026-08-03T03:00:00Z",
      url: "https://github.com/gluesql/gluesql/pull/1983",
    },
    ...(options.largeLists
      ? Array.from({ length: 80 }, (_, index) => ({
          number: 2100 + index,
          title: `Scrollable pull request ${index + 1}`,
          state: "open",
          draft: false,
          author: "kwondo1017",
          labels: [],
          comments: index,
          updatedAt: "2026-08-03T03:00:00Z",
          url: `https://github.com/gluesql/gluesql/pull/${2100 + index}`,
        }))
      : []),
  ];
  const pullFiles = [
    {
      path: PULL_FILE_PATH,
      repoRelativePath: "src/review.rs",
      previousPath: null,
      previousRepoRelativePath: null,
      status: "M",
      additions: 2,
      deletions: 1,
      changes: 3,
      patchAvailable: true,
      blobUrl: null,
      rawUrl: null,
    },
    {
      path: PULL_ROOT_FILE_PATH,
      repoRelativePath: "README.md",
      previousPath: null,
      previousRepoRelativePath: null,
      status: "M",
      additions: 0,
      deletions: 0,
      changes: 0,
      patchAvailable: false,
      blobUrl: null,
      rawUrl: null,
    },
    ...(options.largePullFiles
      ? Array.from({ length: 80 }, (_, index) => ({
          path: `${WORKTREE_ROOT}/generated/pull-${`${index + 1}`.padStart(3, "0")}.rs`,
          repoRelativePath: `generated/pull-${`${index + 1}`.padStart(3, "0")}.rs`,
          previousPath: null,
          previousRepoRelativePath: null,
          status: "M",
          additions: 1,
          deletions: 1,
          changes: 2,
          patchAvailable: true,
          blobUrl: null,
          rawUrl: null,
        }))
      : []),
  ];

  const createdTask = {
    ...task,
    id: CREATED_THREAD_ID,
    taskId: CREATED_THREAD_ID,
    title: "Prepared GitHub source",
    preview: "Prepare this Caffold Task",
    createdMs: task.createdMs + 10,
    updatedMs: task.updatedMs + 10,
    recencyMs: task.recencyMs + 10,
  };
  const createdDetail = {
    taskId: CREATED_THREAD_ID,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task: createdTask,
    events: [],
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
    permissionMode: null,
    model: null,
    reasoningEffort: null,
  };
  const taskDetail = {
    taskId: THREAD_ID,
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
  };
  await page.exposeFunction("__taskGithubDetailBootstrap", (taskId) => {
    if (taskId === THREAD_ID) {
      return taskDetail;
    }
    return taskId === CREATED_THREAD_ID ? createdDetail : null;
  });

  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    if (route.request().method() === "POST") {
      counts.taskCreates += 1;
      requests.taskCreates.push(route.request().postDataJSON());
      return route.fulfill({
        json: createdTaskResponse(createdDetail, {
          section: {
            id: "fixture-section-1",
            name: WORKTREE_ROOT,
            repository: true,
          },
        }),
      });
    }
    const projection = activeTaskProjection([task]);
    if (options.sectionComposerSettings) {
      projection.sections[0].composerSettings = options.sectionComposerSettings;
    }
    return route.fulfill({ json: projection });
  });
  await page.route(new RegExp(`/api/tasks/${THREAD_ID}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail }),
  );
  await page.route(new RegExp(`/api/tasks/${CREATED_THREAD_ID}(?:\\?|$)`), (route) =>
    route.fulfill({ json: createdDetail }),
  );
  await page.route(
    new RegExp(`/api/tasks/${CREATED_THREAD_ID}/prompts(?:\\?|$)`),
    (route) => {
      counts.taskPrompts += 1;
      requests.taskPrompts.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          taskId: CREATED_THREAD_ID,
          turnId: "turn-created-github",
          userMessageId: "message-created-github",
          steered: false,
        },
      });
    },
  );
  await page.route(/\/api\/git\/status(?:\?|$)/, (route) =>
    route.fulfill({ json: { repository, additions: 0, deletions: 0, files: [] } }),
  );
  await page.route(/\/api\/git\/refs(?:\?|$)/, (route) => {
    counts.gitRefs += 1;
    return route.fulfill({
      json: {
        repository,
        refs: [
          { name: "query-plan-limit-offset", kind: "head" },
          { name: "main", kind: "local" },
          { name: "origin/main", kind: "remote" },
        ],
        currentRef: "query-plan-limit-offset",
        defaultBaseRef: "origin/main",
        defaultHeadRef: "query-plan-limit-offset",
      },
    });
  });
  await page.route(/\/api\/github\/status(?:\?|$)/, (route) => {
    const path = new URL(route.request().url()).searchParams.get("path");
    if (path !== WORKTREE_ROOT) {
      return route.fulfill({
        json: {
          repository: null,
          github: null,
          ghAvailable: true,
          authenticated: true,
          issuesAvailable: false,
          pullsAvailable: false,
          message: "No GitHub remote detected",
        },
      });
    }
    return route.fulfill({
      json: {
        repository,
        github,
        ghAvailable: true,
        authenticated: true,
        issuesAvailable: true,
        pullsAvailable: true,
        message: null,
      },
    });
  });
  await page.route(/\/api\/github\/pulls(?:\?|$)/, (route) => {
    counts.pulls += 1;
    const url = new URL(route.request().url());
    const requestedPage = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
    expect(url.searchParams.get("path")).toBe(WORKTREE_ROOT);
    expect(url.searchParams.get("state")).toBe("open");
    expect(url.searchParams.get("perPage")).toBe("50");
    return route.fulfill({
      json: {
        repository,
        github,
        state: "open",
        pulls: pullRows,
        page: requestedPage,
        perPage: 50,
        totalPulls: options.largeLists ? pullRows.length : 53,
        totalPages: 2,
        hasPrevious: requestedPage > 1,
        hasNext: requestedPage < 2,
      },
    });
  });

  await page.route(/\/api\/github\/issues(?:\?|$)/, (route) => {
    counts.issues += 1;
    const url = new URL(route.request().url());
    expect(url.searchParams.get("path")).toBe(WORKTREE_ROOT);
    expect(url.searchParams.get("state")).toBe("open");
    expect(url.searchParams.get("perPage")).toBe("50");
    return route.fulfill({
      json: {
        repository,
        github,
        state: "open",
        issues: issueRows,
        page: 1,
        perPage: 50,
        totalIssues: issueRows.length,
        totalPages: 1,
        hasPrevious: false,
        hasNext: false,
      },
    });
  });
  await page.route(/\/api\/github\/issue(?:\?|$)/, (route) => {
    counts.issue += 1;
    const url = new URL(route.request().url());
    expect(url.searchParams.get("path")).toBe(WORKTREE_ROOT);
    expect(url.searchParams.get("number")).toBe("1984");
    return route.fulfill({
      json: {
        repository,
        github,
        issue,
      },
    });
  });
  await page.route(/\/api\/github\/pull(?:\?|$)/, (route) => {
    counts.pull += 1;
    const url = new URL(route.request().url());
    expect(url.searchParams.get("path")).toBe(WORKTREE_ROOT);
    expect(url.searchParams.get("number")).toBe("1983");
    return route.fulfill({
      json: {
        repository,
        github,
        pull,
      },
    });
  });
  await page.route(/\/api\/github\/pull-head(?:\?|$)/, async (route) => {
    counts.pullHeads += 1;
    const request = route.request().postDataJSON();
    requests.pullHeads.push(request);
    if (controls.pullHeadGate) {
      await controls.pullHeadGate;
    }
    if (controls.pullHeadFailure) {
      return route.fulfill({
        status: controls.pullHeadFailure.status,
        json: {
          error: {
            code: controls.pullHeadFailure.code,
            message: controls.pullHeadFailure.message,
          },
        },
      });
    }
    return route.fulfill({
      json: {
        repository,
        github,
        number: pull.number,
        headRef: `refs/caffold/github/pulls/${pull.number}/${pull.headRefOid}`,
        headOid: pull.headRefOid,
      },
    });
  });
  await page.route(/\/api\/github\/pull-files(?:\?|$)/, (route) => {
    counts.pullFiles += 1;
    const url = new URL(route.request().url());
    expect(url.searchParams.get("path")).toBe(WORKTREE_ROOT);
    expect(url.searchParams.get("number")).toBe("1983");
    return route.fulfill({
      json: {
        repository,
        github,
        number: 1983,
        files: pullFiles,
        totalFiles: pullFiles.length,
      },
    });
  });
  await page.route(/\/api\/github\/pull-file(?:\?|$)/, (route) => {
    counts.pullFile += 1;
    const url = new URL(route.request().url());
    expect(url.searchParams.get("path")).toBe(WORKTREE_ROOT);
    expect(url.searchParams.get("number")).toBe("1983");
    expect(url.searchParams.get("file")).toBe(PULL_FILE_PATH);
    return route.fulfill({
      json: {
        repository,
        github,
        number: 1983,
        path: PULL_FILE_PATH,
        repoRelativePath: "src/review.rs",
        status: "M",
        kind: "PR #1983",
        additions: 2,
        deletions: 1,
        diff: options.longPullDiff
          ? [
              "@@ -1,80 +1,80 @@",
              ...Array.from({ length: 80 }, (_, index) => [
                `-old pull review ${index + 1}`,
                `+new pull review ${index + 1}`,
              ]).flat(),
            ].join("\n")
          : "@@ -1 +1,2 @@\n-old review\n+new Task-owned review\n+fresh route",
        diffUnavailable: false,
        message: null,
      },
    });
  });

  return { task, repository, github, counts, requests, controls, pull };
}

async function chooseLinkedWorktreeGithubList(page, name) {
  const summary = page.locator("caffold-task-detail-summary");
  const detailHeader = page.locator(".detail-layout-summary");
  await expect(summary).toContainText("query-plan-limit-offset");
  const popover = detailHeader.locator(
    "caffold-task-detail-git > .task-git-popover",
  );
  await detailHeader.getByRole("button", { name: "Open Git and GitHub" }).click();
  await expect(popover).toBeVisible();
  await popover.getByRole("button", { name, exact: true }).click();
  await expect(popover).toBeHidden();
}

async function openLinkedWorktreePullRequests(page) {
  await page.goto(`/tasks/${THREAD_ID}`);
  await chooseLinkedWorktreeGithubList(page, "Pull Requests");
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls`);
}

async function openLinkedWorktreePull(page) {
  await openLinkedWorktreePullRequests(page);
  await page.locator('button[data-pull-number="1983"]').click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls/1983`);
  return page.locator("caffold-github-pull-detail-page");
}

async function rootPullTreeNames(tree) {
  return tree
    .locator(
      ":scope .file-tree-rows > li:not([data-file-tree-parent-key]) .file-tree-name",
    )
    .allTextContents();
}

async function openLinkedWorktreeIssue(page) {
  await page.goto(`/tasks/${THREAD_ID}`);
  await chooseLinkedWorktreeGithubList(page, "Issues");
  await activateActionHint(page, /Open issue #1984: Keep task GitHub lists fresh$/);
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/issues/1984`);
  return page.locator("caffold-github-issue-detail-page");
}

async function activatePopupActionHint(page, control, accessibleName, url) {
  await control.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  await waitForActionHintTarget(page, accessibleName);
  const popupPromise = page.waitForEvent("popup");
  await activateActionHint(page, accessibleName);
  const popup = await popupPromise;
  await expect(popup).toHaveURL(url);
  await popup.close();
}

async function taskGithubPaneGeometry(page, options = {}) {
  const [detailPane, navigationPane] = await elementHandles(page.locator("caffold-task-workspace"), [
    ".task-workspace-detail-pane",
    ".task-workspace-master-pane",
  ]);
  return page.locator("caffold-task-github-layout").evaluate((layout, { geometryOptions, detailPane, navigationPane }) => {
    const detailBounds = detailPane.getBoundingClientRect();
    // The layout, the Issues or Pull Requests layout its mode shows, and the
    // page each draw into a shadow root of their own.
    const layoutRoot = layout.shadowRoot;
    const mode = layoutRoot.querySelector(".github-review-view:not([hidden])");
    const modeLayout = mode.querySelector(
      "caffold-github-issues-layout, caffold-github-pulls-layout",
    );
    const pageElement = modeLayout.shadowRoot.querySelector(geometryOptions.pageSelector);
    const roots = [layoutRoot, modeLayout.shadowRoot, pageElement.shadowRoot];
    const elements = [
      ["layout", layout],
      ["surface", layoutRoot.querySelector(".task-github-surface")],
      ["domain header", layoutRoot.querySelector(".task-domain-header")],
      ["domain title", layoutRoot.querySelector(".task-domain-title")],
      ["domain subtitle", layoutRoot.querySelector(".task-domain-subtitle")],
      ["domain body", layoutRoot.querySelector(".task-domain-body")],
      ["mode", mode],
      ["page", pageElement],
      ...geometryOptions.descendantSelectors.flatMap((selector) => {
        const matches = roots.flatMap((root) => [...root.querySelectorAll(selector)]);
        return matches.length
          ? matches.map((element, index) => [`${selector} ${index}`, element])
          : [[`${selector} missing`, null]];
      }),
    ];
    const markdown = pageElement.shadowRoot.querySelector("caffold-github-markdown");
    const markdownRoot = markdown?.shadowRoot;
    const ordinaryMarkdownElements = [
      ...(markdownRoot?.querySelectorAll(".markdown-body, h1, p, ul") ?? []),
    ];
    for (const [index, element] of ordinaryMarkdownElements.entries()) {
      elements.push([`markdown ordinary ${index}`, element]);
    }
    const pre = markdownRoot?.querySelector("pre");
    const tableScroll = markdownRoot?.querySelector(".markdown-table-scroll");
    if (pre) {
      elements.push(["fenced code scroller", pre]);
    }
    if (tableScroll) {
      elements.push(["table scroller", tableScroll]);
    }

    const outsideDetail = elements
      .filter(([, element]) => {
        if (!element) {
          return true;
        }
        const bounds = element.getBoundingClientRect();
        return (
          bounds.width <= 0 ||
          bounds.left < detailBounds.left - 1 ||
          bounds.right > detailBounds.right + 1
        );
      })
      .map(([name]) => name);
    const title = pageElement.shadowRoot.querySelector(geometryOptions.titleSelector);
    const domainSubtitle = layoutRoot.querySelector(".task-domain-subtitle");

    return {
      detailWidth: detailBounds.width,
      navigationWidth: navigationPane.getBoundingClientRect().width,
      outsideDetail,
      layoutHorizontalOverflow: layout.scrollWidth > layout.clientWidth + 1,
      pageHorizontalOverflow:
        document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      ordinaryMarkdownHorizontalOverflow: ordinaryMarkdownElements.some(
        (element) => element.scrollWidth > element.clientWidth + 1,
      ),
      domainSubtitleClipped:
        domainSubtitle.scrollWidth > domainSubtitle.clientWidth + 1,
      titleClipped: title.scrollWidth > title.clientWidth + 1,
      preOwnsOverflow: Boolean(pre && pre.scrollWidth > pre.clientWidth + 1),
      tableOwnsOverflow: Boolean(
        tableScroll && tableScroll.scrollWidth > tableScroll.clientWidth + 1,
      ),
    };
  }, { geometryOptions: options, detailPane, navigationPane });
}

test("opens direct and rendered Issue links through the Issue owner", { tag: "@all-viewports" }, async ({
  context,
  page,
}, testInfo) => {
  await context.route("https://github.com/gluesql/gluesql/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>GitHub link target</title>",
    }),
  );
  const issueBodyUrl =
    "https://github.com/gluesql/gluesql/issues/1984#issue-body-reference";
  await installLinkedWorktreeGithubFixture(page, {
    issueBodyHtml:
      `<p><a href="${issueBodyUrl}" target="_blank" rel="noreferrer">Issue body reference</a></p>`,
  });

  await page.goto(`/tasks/${THREAD_ID}/github/issues/1984`);
  const issueDetail = page.locator("caffold-github-issue-detail-page");
  const issueBodyReference = issueDetail.getByRole("link", {
    name: "Issue body reference",
    exact: true,
  });
  await issueBodyReference.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));

  const issueHint = await enterActionHints(page);
  await expect(
    issueHint.getByLabel(/Open issue #1984 on GitHub in a new tab$/),
  ).toBeVisible();
  await expect(
    issueHint.getByLabel(/Open Issue body reference in a new tab$/),
  ).toBeVisible();
  await captureReviewScreenshot(page, testInfo, "github-issue-link-hints");
  await page.keyboard.press("Escape");

  await activatePopupActionHint(
    page,
    issueDetail.getByRole("link", { name: "GitHub", exact: true }),
    /Open issue #1984 on GitHub in a new tab$/,
    "https://github.com/gluesql/gluesql/issues/1984",
  );
  await activatePopupActionHint(
    page,
    issueBodyReference,
    /Open Issue body reference in a new tab$/,
    issueBodyUrl,
  );
});

test("a folded section of GitHub content opens with F, and its links then get codes", { tag: "@server-steady" }, async ({
  context,
  page,
}) => {
  await context.route("https://github.com/gluesql/gluesql/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>GitHub link target</title>",
    }),
  );
  const foldedUrl =
    "https://github.com/gluesql/gluesql/pull/1983#folded-reference";
  await installLinkedWorktreeGithubFixture(page, {
    pullBodyHtml:
      `<p>Summary first.</p><details><summary>Test output</summary><p><a href="${foldedUrl}" target="_blank" rel="noreferrer">Folded reference</a></p><details><summary>Raw log</summary><p>Log lines.</p></details></details>`,
  });
  await page.goto(`/tasks/${THREAD_ID}/github/pulls/1983`);
  const pullDetail = page.locator("caffold-github-pull-detail-page");
  const details = pullDetail.locator("caffold-github-markdown details").first();
  const folded = pullDetail.getByRole("link", {
    name: "Folded reference",
    exact: true,
  });
  // The pull body's two sections; the Task list's Section headers fold too.
  const disclosureLabels = () => page.locator("caffold-app-shell").evaluate(
    (shell) => shell.actionHintScope().targets
      .map((target) => target.label)
      .filter((label) => /^(Expand|Collapse) (Test output|Raw log)$/.test(label)),
  );
  await expect(details).not.toHaveAttribute("open", "");

  // Chromium still gives a section folded inside a closed one a layout box.
  await waitForActionHintTarget(page, "Expand Test output");
  expect(await disclosureLabels()).toEqual(["Expand Test output"]);
  await activateActionHint(page, /Expand Test output$/);
  await expect(details).toHaveAttribute("open", "");
  await expect(folded).toBeVisible();
  await waitForActionHintTarget(page, "Expand Raw log");

  // The link had no name to show while it was folded; a new session has one.
  await activatePopupActionHint(
    page,
    folded,
    /Open Folded reference in a new tab$/,
    foldedUrl,
  );

  await waitForActionHintTarget(page, "Collapse Test output");
  await activateActionHint(page, /Collapse Test output$/);
  await expect(details).not.toHaveAttribute("open", "");
});

test("opens direct and rendered Pull links through the Pull owner", { tag: "@all-viewports" }, async ({
  context,
  page,
}, testInfo) => {
  await context.route("https://github.com/gluesql/gluesql/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>GitHub link target</title>",
    }),
  );
  const pullBodyUrl =
    "https://github.com/gluesql/gluesql/pull/1983#pull-body-reference";
  const commentUrl =
    "https://github.com/gluesql/gluesql/pull/1983#issuecomment-1";
  const commentBodyUrl =
    "https://github.com/gluesql/gluesql/pull/1983#comment-body-reference";
  const reviewBodyUrl =
    "https://github.com/gluesql/gluesql/pull/1983#review-body-reference";
  const commitUrl =
    "https://github.com/gluesql/gluesql/commit/3333333333333333333333333333333333333333";
  const { pull } = await installLinkedWorktreeGithubFixture(page, {
    pullBodyHtml:
      `<p><a href="${pullBodyUrl}" target="_blank" rel="noreferrer">Pull body reference</a></p>`,
  });
  pull.conversationComments = [{
    author: "maintainer",
    body: "Please preserve the review workflow.",
    bodyHtml:
      `<p><a href="${commentBodyUrl}" target="_blank" rel="noreferrer">Comment body reference</a></p>`,
    createdAt: "2026-08-03T02:30:00Z",
    updatedAt: "2026-08-03T02:30:00Z",
    url: commentUrl,
  }];
  pull.reviewComments = [{
    author: "reviewer",
    state: "CHANGES_REQUESTED",
    body: "Use the exact head.",
    bodyHtml:
      `<p><a href="${reviewBodyUrl}" target="_blank" rel="noreferrer">Review body reference</a></p>`,
    submittedAt: "2026-08-03T02:45:00Z",
  }];
  pull.commitSummaries = [{
    sha: "3333333333333333333333333333333333333333",
    shortSha: "3333333",
    subject: "Keep native GitHub links",
    authorName: "maintainer",
    committedAt: "2026-08-03T02:50:00Z",
    url: commitUrl,
  }];

  await page.goto(`/tasks/${THREAD_ID}/github/pulls/1983`);
  const pullDetail = page.locator("caffold-github-pull-detail-page");
  const pullHeaderLink = pullDetail.locator("a.github-pull-link");
  const pullBodyReference = pullDetail.getByRole("link", {
    name: "Pull body reference",
    exact: true,
  });
  await pullBodyReference.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));

  const pullHint = await enterActionHints(page);
  if (testInfo.project.name === "phone") {
    await expect(pullHeaderLink).toBeHidden();
    await expect(
      pullHint.getByLabel(/Open pull request #1983 on GitHub in a new tab$/),
    ).toHaveCount(0);
  } else {
    await expect(
      pullHint.getByLabel(/Open pull request #1983 on GitHub in a new tab$/),
    ).toBeVisible();
  }
  await expect(
    pullHint.getByLabel(/Open Pull body reference in a new tab$/),
  ).toBeVisible();
  await captureReviewScreenshot(page, testInfo, "github-pull-link-hints");
  await page.keyboard.press("Escape");

  if (testInfo.project.name !== "phone") {
    await activatePopupActionHint(
      page,
      pullHeaderLink,
      /Open pull request #1983 on GitHub in a new tab$/,
      "https://github.com/gluesql/gluesql/pull/1983",
    );
  }
  await activatePopupActionHint(
    page,
    pullBodyReference,
    /Open Pull body reference in a new tab$/,
    pullBodyUrl,
  );
  await activatePopupActionHint(
    page,
    pullDetail.locator('a[data-github-pull-comment-index="0"]'),
    /Open conversation comment 1 on GitHub in a new tab$/,
    commentUrl,
  );
  await activatePopupActionHint(
    page,
    pullDetail.getByRole("link", {
      name: "Comment body reference",
      exact: true,
    }),
    /Open Comment body reference in a new tab$/,
    commentBodyUrl,
  );
  await activatePopupActionHint(
    page,
    pullDetail.getByRole("link", {
      name: "Review body reference",
      exact: true,
    }),
    /Open Review body reference in a new tab$/,
    reviewBodyUrl,
  );
  await activatePopupActionHint(
    page,
    pullDetail.locator('a[data-github-pull-commit-index="0"]'),
    /Open commit 3333333 on GitHub in a new tab$/,
    commitUrl,
  );

  const links = [pullDetail.locator('a[data-github-pull-commit-index="0"]')];
  if (testInfo.project.name !== "phone") links.push(pullHeaderLink);
  for (const link of links) {
    await link.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await link.evaluate((element) => element.blur());
    const resting = await focusLook(link);
    await link.hover();
    const hovered = await focusLook(link);
    await page.mouse.move(0, 0);
    await page.keyboard.press("Shift");
    await link.evaluate((element) => element.focus());
    expect(await link.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    const focused = await focusLook(link);
    expect(focused).not.toEqual(resting);
    expect(hovered).toEqual(await pointerHovers(page) ? focused : resting);
  }
});

test("contains Issue list and detail content within the foldable Task pane", { tag: "@foldable" }, async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 933, height: 704 });
  await installLinkedWorktreeGithubFixture(page, {
    githubNameWithOwner: LONG_GITHUB_NAME_WITH_OWNER,
    issueTitle: LONG_ISSUE_TITLE,
    issueBodyHtml: CONSTRAINED_MARKDOWN_HTML,
  });
  await page.goto(`/tasks/${THREAD_ID}/github/issues`);

  const workspace = page.locator("caffold-task-workspace");
  const resizer = workspace.getByRole("separator", { name: "Resize navigation pane" });
  const issueButton = page.locator('button[data-issue-number="1984"]');
  await expect(resizer).toHaveAttribute("aria-valuenow", "380");
  await expect(issueButton).toContainText(LONG_ISSUE_TITLE);
  const listGeometry = await taskGithubPaneGeometry(page, {
    pageSelector: "caffold-github-issues-list-page",
    descendantSelectors: [
      "caffold-github-issues-layout",
      ".github-issues-panel",
      ".github-issues-list",
      ".github-issue-button",
    ],
    titleSelector: ".github-issue-title",
  });
  expect(listGeometry).toMatchObject({
    navigationWidth: 380,
    detailWidth: 553,
    outsideDetail: [],
    layoutHorizontalOverflow: false,
    pageHorizontalOverflow: false,
    ordinaryMarkdownHorizontalOverflow: false,
    domainSubtitleClipped: true,
    titleClipped: true,
  });

  await issueButton.click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/issues/1984`);
  const issueDetail = page.locator("caffold-github-issue-detail-page");
  await expect(issueDetail.getByRole("button", { name: "Start Task for issue #1984" })).toBeVisible();
  const detailGeometryOptions = {
    pageSelector: "caffold-github-issue-detail-page",
    descendantSelectors: [
      "caffold-github-issues-layout",
      ".github-issue-viewer-panel",
      ".github-issue-viewer-panel > header",
      ".github-issue-viewer-title-row",
      ".github-issue-actions",
      ".github-issue-actions > *",
      ".github-issue-body",
    ],
    titleSelector: ".github-issue-viewer-title-row h2",
  };
  const defaultGeometry = await taskGithubPaneGeometry(page, detailGeometryOptions);
  expect(defaultGeometry).toMatchObject({
    navigationWidth: 380,
    detailWidth: 553,
    outsideDetail: [],
    layoutHorizontalOverflow: false,
    pageHorizontalOverflow: false,
    ordinaryMarkdownHorizontalOverflow: false,
    domainSubtitleClipped: true,
    titleClipped: true,
    preOwnsOverflow: true,
    tableOwnsOverflow: true,
  });

  await resizer.focus();
  await resizer.press("End");
  await expect(resizer).toHaveAttribute("aria-valuenow", "413");
  const maximizedGeometry = await taskGithubPaneGeometry(page, detailGeometryOptions);
  expect(maximizedGeometry).toMatchObject({
    navigationWidth: 413,
    detailWidth: 520,
    outsideDetail: [],
    layoutHorizontalOverflow: false,
    pageHorizontalOverflow: false,
    ordinaryMarkdownHorizontalOverflow: false,
    domainSubtitleClipped: true,
    titleClipped: true,
    preOwnsOverflow: true,
    tableOwnsOverflow: true,
  });
  await captureReviewScreenshot(page, testInfo, "github-issue-detail-foldable-contained");

  await page.setViewportSize({ width: 900, height: 704 });
  await expect(resizer).toHaveAttribute("aria-valuenow", "380");
  const boundaryGeometry = await taskGithubPaneGeometry(page, detailGeometryOptions);
  expect(boundaryGeometry).toMatchObject({
    navigationWidth: 380,
    detailWidth: 520,
    outsideDetail: [],
    layoutHorizontalOverflow: false,
    pageHorizontalOverflow: false,
    ordinaryMarkdownHorizontalOverflow: false,
    domainSubtitleClipped: true,
    titleClipped: true,
    preOwnsOverflow: true,
    tableOwnsOverflow: true,
  });
});

test("scrolls a retained GitHub Issue body through its public Shadow DOM host", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installLinkedWorktreeGithubFixture(page, {
    issueBodyHtml: [
      CONSTRAINED_MARKDOWN_HTML,
      ...Array.from(
        { length: 100 },
        (_, index) => `<p>Issue keyboard scroll line ${index + 1}</p>`,
      ),
      '<p><a href="https://example.com/deep-issue-link" target="_blank">Deep issue reference</a></p>',
    ].join(""),
  });
  await page.goto(`/tasks/${THREAD_ID}/github/issues/1984`);

  const body = page.locator(
    "caffold-github-issue-detail-page caffold-github-markdown.github-issue-body",
  );
  const workspace = page.locator(".task-workspace-surface");
  const selector = page.locator("caffold-scroll-surface-selector > dialog:modal");
  const hud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );
  await expect(body).toContainText("Issue keyboard scroll line 100");
  await expect.poll(() => body.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  const code = body.locator("pre").first();
  const table = body.locator(".markdown-table-scroll").first();
  await expect.poll(() => code.evaluate(
    (element) => element.scrollWidth > element.clientWidth + 1,
  )).toBe(true);
  await expect.poll(() => table.evaluate(
    (element) => element.scrollWidth > element.clientWidth + 1,
  )).toBe(true);

  const initialHints = await enterActionHints(page);
  await expect(
    initialHints.getByLabel(/ — Open Deep issue reference in a new tab$/),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  await workspace.focus();
  await page.keyboard.press("s");
  await expect(selector).toBeVisible();
  const badges = selector.locator("button[data-scroll-surface-code]");
  await expect(badges).toHaveCount(3);
  expect(new Set(await badges.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("aria-label")
      .replace(/^[A-Z]+ — /, ""))
  ))).toEqual(new Set([
    "Issue description",
    "Issue description code block 1",
    "Issue description Markdown table 1",
  ]));
  await captureReviewScreenshot(
    page,
    testInfo,
    "github-issue-nested-scroll-selector",
  );

  const bodyBeforeNested = await body.evaluate((element) => element.scrollTop);
  await selector.getByLabel(
    /^[A-Z]+ — Issue description code block 1$/,
  ).click();
  await expect(hud).toContainText(
    "Scroll: Issue description code block 1",
  );
  await expect(hud.locator("[data-scroll-mode-shortcut-help]"))
    .toContainText("?");
  await page.keyboard.press("l");
  await expect.poll(() => code.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  expect(await body.evaluate((element) => element.scrollTop)).toBe(
    bodyBeforeNested,
  );
  expect(await table.evaluate((element) => element.scrollLeft)).toBe(0);
  await page.keyboard.press("Escape");

  await workspace.focus();
  await page.keyboard.press("s");
  await selector.getByLabel(
    /^[A-Z]+ — Issue description Markdown table 1$/,
  ).click();
  await page.keyboard.press("l");
  await expect.poll(() => table.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");

  await workspace.focus();
  await page.keyboard.press("s");
  await selector.getByLabel(/^[A-Z]+ — Issue description$/).click();
  await expect(hud).toContainText("Scroll: Issue description");
  await page.keyboard.press("j");
  await expect.poll(() => body.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");

  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect.poll(() => body.evaluate((element) =>
    element.scrollTop + element.clientHeight >= element.scrollHeight - 1
  )).toBe(true);
  const scrolledHints = await enterActionHints(page);
  await expect(
    scrolledHints.getByLabel(/ — Open Deep issue reference in a new tab$/),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Back to issues" }).click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/issues`);
  await expect(hud).toBeHidden();
  const consumed = await workspace.evaluate((element) => {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      composed: true,
      cancelable: true,
      code: "KeyS",
      key: "s",
    });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(consumed).toBe(false);
  await expect(selector).toBeHidden();
});

test("scrolls GitHub lists, Pull detail, and exact Pull Files surfaces from the root", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, height: 360 });
  await installLinkedWorktreeGithubFixture(page, {
    largeLists: true,
    largePullFiles: true,
    longPullDiff: true,
    pullBodyHtml: [
      '<pre><code>const pullRequestWideLine = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";</code></pre>',
      ...Array.from(
        { length: 100 },
        (_, index) => `<p>Pull keyboard scroll line ${index + 1}</p>`,
      ),
    ].join(""),
  });

  const workspace = page.locator(".task-workspace-surface");
  const selector = page.locator("caffold-scroll-surface-selector > dialog:modal");
  const hud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );

  const scrollSingleSurface = async (scrollport, label) => {
    await expect.poll(() => scrollport.evaluate(
      (element) => element.scrollHeight > element.clientHeight + 1,
    )).toBe(true);
    await workspace.focus();
    await page.keyboard.press("s");
    await expect(selector).toBeHidden();
    await expect(hud).toContainText(`Scroll: ${label}`);
    await page.keyboard.press("j");
    await expect.poll(() => scrollport.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await expect(hud).toBeHidden();
  };

  await page.goto(`/tasks/${THREAD_ID}/github/issues`);
  await scrollSingleSurface(
    page.locator("caffold-github-issues-list-page .github-issues-list"),
    "GitHub issues",
  );

  await page.goto(`/tasks/${THREAD_ID}/github/pulls`);
  await scrollSingleSurface(
    page.locator("caffold-github-pulls-list-page .github-pulls-list"),
    "GitHub pull requests",
  );

  await page.goto(`/tasks/${THREAD_ID}/github/pulls/1983`);
  const pullDetailScroll = page.locator(
    "caffold-github-pull-detail-page .github-pull-viewer-scroll",
  );
  const pullCode = page.locator(
    "caffold-github-pull-detail-page caffold-github-markdown",
  ).first().locator("pre").first();
  await expect.poll(() => pullDetailScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await expect.poll(() => pullCode.evaluate(
    (element) => element.scrollWidth > element.clientWidth + 1,
  )).toBe(true);

  await workspace.focus();
  await page.keyboard.press("s");
  await expect(selector).toBeVisible();
  await expect(selector.locator("button[data-scroll-surface-code]")).toHaveCount(2);
  await selector.getByLabel(
    /^[A-Z]+ — Pull request Markdown 1 code block 1$/,
  ).click();
  const pullDetailBeforeCode = await pullDetailScroll.evaluate(
    (element) => element.scrollTop,
  );
  await page.keyboard.press("l");
  await expect.poll(() => pullCode.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  expect(await pullDetailScroll.evaluate((element) => element.scrollTop)).toBe(
    pullDetailBeforeCode,
  );
  await page.keyboard.press("Escape");

  await workspace.focus();
  await page.keyboard.press("s");
  await selector.getByLabel(/^[A-Z]+ — Pull request details$/).click();
  await page.keyboard.press("j");
  await expect.poll(() =>
    pullDetailScroll.evaluate((element) => element.scrollTop)
  ).toBeGreaterThan(0);
  await page.keyboard.press("Escape");

  await activateActionHint(page, /Open files for PR #1983$/);
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls/1983/files`);

  const treeScroll = page.locator(
    "caffold-github-pull-files-page caffold-file-tree .file-tree-scroll",
  );
  await expect.poll(() => treeScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);

  const pullFilesSeparator = page.locator(
    "caffold-github-pull-files-page",
  ).getByRole("separator", { name: "Resize review side panel" });
  if (testInfo.project.name === "phone") {
    await expect(pullFilesSeparator).toBeHidden();
    const pullFileHints = await enterActionHints(page);
    await expect(
      pullFileHints.getByLabel(/ — Resize review side panel$/),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await workspace.focus();
    await page.keyboard.press("s");
    await expect(selector).toBeHidden();
    await expect(hud).toContainText("Scroll: Pull request files");
    await page.keyboard.press("j");
    await expect.poll(() => treeScroll.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await page.keyboard.press("Escape");
  } else {
    const before = Number(
      await pullFilesSeparator.getAttribute("aria-valuenow"),
    );
    await activateActionHint(page, "Resize review side panel");
    await expect(pullFilesSeparator).toBeFocused();
    await pullFilesSeparator.press("ArrowRight");
    await expect.poll(async () =>
      Number(await pullFilesSeparator.getAttribute("aria-valuenow"))
    ).toBeGreaterThan(before);
  }

  const reviewFile = page.locator(
    `caffold-github-pull-files-page button[data-file-tree-path="${PULL_FILE_PATH}"]`,
  );
  await reviewFile.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  await activateActionHint(page, /Show pull request diff for src\/review\.rs$/);
  const diffScroll = page.locator(
    "caffold-github-pull-files-page caffold-review-file-viewer:not([hidden]) " +
      "caffold-diff-viewer .diff-lines",
  );
  await expect(diffScroll).toContainText("new pull review 80");
  await expect.poll(() => diffScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await treeScroll.evaluate((element) => {
    if (element.scrollTop === 0) {
      return;
    }
    return new Promise((resolve) => {
      element.addEventListener("scroll", () => resolve(), { once: true });
      element.scrollTop = 0;
    });
  });

  await workspace.focus();
  await page.keyboard.press("s");
  // Below a wide window an open file takes the width: the phone shows it
  // alone and the drawer folds the list away.
  if (testInfo.project.name !== "desktop") {
    await expect(selector).toBeHidden();
    await expect(hud).toContainText("Scroll: src/review.rs diff");
  } else {
    await expect(selector).toBeVisible();
    const badges = selector.locator("button[data-scroll-surface-code]");
    await expect(badges).toHaveCount(2);
    expect(new Set(await badges.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("aria-label")
        .replace(/^[A-Z]+ — /, ""))
    ))).toEqual(new Set(["Pull request files", "src/review.rs diff"]));
    await selector.getByLabel(/^[A-Z]+ — Pull request files$/).click();
    await page.keyboard.press("j");
    await expect.poll(() => treeScroll.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    expect(await diffScroll.evaluate((element) => element.scrollTop)).toBe(0);
    await page.keyboard.press("Escape");

    await workspace.focus();
    await page.keyboard.press("s");
    await selector.getByLabel(/^[A-Z]+ — src\/review\.rs diff$/).click();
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

test("keeps Pull Request headers, actions, and Markdown inside the foldable Task pane", { tag: "@foldable" }, async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 933, height: 704 });
  await installLinkedWorktreeGithubFixture(page, {
    githubNameWithOwner: LONG_GITHUB_NAME_WITH_OWNER,
    pullTitle: LONG_PULL_TITLE,
    pullBodyHtml: CONSTRAINED_MARKDOWN_HTML,
  });
  await page.goto(`/tasks/${THREAD_ID}/github/pulls`);

  const workspace = page.locator("caffold-task-workspace");
  const resizer = workspace.getByRole("separator", { name: "Resize navigation pane" });
  await resizer.focus();
  await resizer.press("End");
  await expect(resizer).toHaveAttribute("aria-valuenow", "413");
  const pullButton = page.locator('button[data-pull-number="1983"]');
  await expect(pullButton).toContainText(LONG_PULL_TITLE);
  const listGeometry = await taskGithubPaneGeometry(page, {
    pageSelector: "caffold-github-pulls-list-page",
    descendantSelectors: [
      "caffold-github-pulls-layout",
      ".github-pulls-panel",
      ".github-pulls-list",
      ".github-pull-button",
    ],
    titleSelector: ".github-pull-title > span",
  });
  expect(listGeometry).toMatchObject({
    navigationWidth: 413,
    detailWidth: 520,
    outsideDetail: [],
    layoutHorizontalOverflow: false,
    pageHorizontalOverflow: false,
    domainSubtitleClipped: true,
    titleClipped: true,
  });

  await pullButton.click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls/1983`);
  const pullDetail = page.locator("caffold-github-pull-detail-page");
  await expect(pullDetail.getByRole("button", { name: "Start Task for pull request #1983" })).toBeVisible();
  await expect(pullDetail.getByRole("button", { name: "Open files for PR #1983" })).toBeVisible();
  await expect(pullDetail.getByRole("link", { name: "GitHub", exact: true }).first()).toBeVisible();
  const detailGeometry = await taskGithubPaneGeometry(page, {
    pageSelector: "caffold-github-pull-detail-page",
    descendantSelectors: [
      "caffold-github-pulls-layout",
      ".github-pull-viewer-panel",
      ".github-pull-viewer-panel > header",
      ".github-pull-viewer-title-row",
      ".github-pull-actions",
      ".github-pull-actions > *",
      ".github-pull-viewer-scroll",
      ".github-pull-body-section",
    ],
    titleSelector: ".github-pull-viewer-title-row h2",
  });
  expect(detailGeometry).toMatchObject({
    navigationWidth: 413,
    detailWidth: 520,
    outsideDetail: [],
    layoutHorizontalOverflow: false,
    pageHorizontalOverflow: false,
    ordinaryMarkdownHorizontalOverflow: false,
    domainSubtitleClipped: true,
    titleClipped: true,
    preOwnsOverflow: true,
    tableOwnsOverflow: true,
  });
  await captureReviewScreenshot(page, testInfo, "github-pull-detail-foldable-contained");
});

test("retains the same Task GitHub DOM and refreshes lists when reactivated", { tag: "@server-steady" }, async ({ page }) => {
  const fixture = await installLinkedWorktreeGithubFixture(page);

  await page.goto(`/tasks/${THREAD_ID}`);
  await expect(page.getByRole("button", { name: "Open Git and GitHub" })).toBeEnabled();
  const githubLayout = page.locator("caffold-task-github-layout");
  await expect(githubLayout).toHaveCount(0);
  await chooseLinkedWorktreeGithubList(page, "Pull Requests");
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls`);
  const pullsPage = page.locator("caffold-github-pulls-list-page");
  await expect(pullsPage).toContainText(
    "Reject unsupported table function arguments",
  );
  expect(fixture.counts.pulls).toBe(1);
  await expect(page.locator("caffold-task-git-layout")).toHaveCount(0);
  await expect(githubLayout).toHaveJSProperty("active", true);
  await githubLayout.evaluate((layout) => {
    layout.dataset.testIdentity = "retained";
  });

  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}`);
  await expect(githubLayout).toBeHidden();
  await expect(githubLayout).toHaveAttribute("data-test-identity", "retained");
  await expect(githubLayout).toHaveJSProperty("active", false);
  expect(fixture.counts.pulls).toBe(1);

  await chooseLinkedWorktreeGithubList(page, "Pull Requests");
  await expect.poll(() => fixture.counts.pulls).toBe(2);
  await expect(githubLayout).toHaveAttribute("data-test-identity", "retained");

  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}`);
  await chooseLinkedWorktreeGithubList(page, "Issues");
  const issuesPage = page.locator("caffold-github-issues-list-page");
  const domainHeader = githubLayout.locator(
    ":scope > .task-github-surface > .task-domain-header",
  );
  await expect(domainHeader.locator("h2")).toHaveText("Issues");
  await expect(domainHeader.locator(".task-domain-subtitle")).toHaveText(
    "gluesql/gluesql · 1 issue",
  );
  await expect(issuesPage).toContainText("Keep task GitHub lists fresh");
  await expect(issuesPage.locator(".github-issues-panel > header")).toHaveCount(0);
  expect(fixture.counts.issues).toBe(1);

  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}`);
  await chooseLinkedWorktreeGithubList(page, "Issues");
  await expect.poll(() => fixture.counts.issues).toBe(2);
});

test("keeps loaded GitHub routes stable across unrelated Task stream updates", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const fixture = await installLinkedWorktreeGithubFixture(page);
  await page.goto(`/tasks/${THREAD_ID}`);
  await chooseLinkedWorktreeGithubList(page, "Issues");

  const issuesPage = page.locator("caffold-github-issues-list-page");
  await expect(issuesPage).toContainText("Keep task GitHub lists fresh");
  expect(fixture.counts.issues).toBe(1);
  await emitGithubTaskEvent(page, 2);
  await expect(issuesPage).toContainText("Keep task GitHub lists fresh");
  await expect(issuesPage).not.toContainText("Loading issues...");
  expect(fixture.counts.issues).toBe(1);

  await page.locator('button[data-issue-number="1984"]').click();
  const issueDetail = page.locator("caffold-github-issue-detail-page");
  await expect(issueDetail).toContainText("Fresh Task-owned Issue detail");
  await expectDomainBackChrome(
    page.locator(
      "caffold-task-github-layout > .task-github-surface > .task-domain-header",
    ),
    "Back to issues",
    { square: testInfo.project.name !== "phone" },
  );
  expect(fixture.counts.issue).toBe(1);
  await emitGithubTaskEvent(page, 3);
  await expect(issueDetail).toContainText("Fresh Task-owned Issue detail");
  expect(fixture.counts.issue).toBe(1);

  await chooseLinkedWorktreeGithubList(page, "Pull Requests");
  const pullsPage = page.locator("caffold-github-pulls-list-page");
  await expect(pullsPage).toContainText("Reject unsupported table function arguments");
  expect(fixture.counts.pulls).toBe(1);
  await emitGithubTaskEvent(page, 4);
  await expect(pullsPage).toContainText("Reject unsupported table function arguments");
  await expect(pullsPage).not.toContainText("Loading pull requests...");
  expect(fixture.counts.pulls).toBe(1);

  await page.locator('button[data-pull-number="1983"]').click();
  const pullDetail = page.locator("caffold-github-pull-detail-page");
  await expect(pullDetail).toContainText("Task-owned Pull Request detail");
  expect(fixture.counts.pull).toBe(1);
  await emitGithubTaskEvent(page, 5);
  await expect(pullDetail).toContainText("Task-owned Pull Request detail");
  expect(fixture.counts.pull).toBe(1);

  await pullDetail.getByRole("button", { name: "Open files for PR #1983" }).click();
  const pullFile = page.locator(`button[data-file-tree-path="${PULL_FILE_PATH}"]`);
  await expect(pullFile).toBeVisible();
  expect(fixture.counts.pullFiles).toBe(1);
  await emitGithubTaskEvent(page, 6);
  await expect(pullFile).toBeVisible();
  expect(fixture.counts.pullFiles).toBe(1);

  await pullFile.click();
  const pullDiff = page.locator("caffold-github-pull-files-page caffold-diff-viewer");
  await expect(pullDiff).toContainText("new Task-owned review");
  expect(fixture.counts.pullFile).toBe(1);
  await emitGithubTaskEvent(page, 7);
  await expect(pullDiff).toContainText("new Task-owned review");
  expect(fixture.counts.pullFile).toBe(1);
});

test("toggles retained Pull Files directories through the GitHub owner", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installLinkedWorktreeGithubFixture(page);
  const pullDetail = await openLinkedWorktreePull(page);
  await pullDetail.getByRole("button", { name: "Open files for PR #1983" }).click();

  const tree = page.locator(
    "caffold-github-pull-files-tree caffold-file-tree",
  );
  await expect(tree).toBeVisible();
  const srcDirectory = tree.locator(
    'button[data-file-tree-path="src"]',
  );
  const srcFile = tree.locator(
    `button[data-file-tree-path="${PULL_FILE_PATH}"]`,
  );
  await expect(srcDirectory).toHaveAccessibleName("Collapse src");
  await expect(srcFile).toBeVisible();

  await activateActionHint(page, /Collapse src$/);
  await expect(actionHintDialog(page)).toBeHidden();
  await expect(srcDirectory).toHaveAccessibleName("Modified. Expand src");
  await expect(srcFile).toHaveCount(0);
  await expect(srcDirectory).toBeFocused();

  await activateActionHint(page, /Expand src$/);
  await expect(srcDirectory).toHaveAccessibleName("Collapse src");
  await expect(srcFile).toBeVisible();
});

test("applies the global ordering to GitHub PR Files without refetching", { tag: "@server-steady" }, async ({
  page,
}) => {
  const fixture = await installLinkedWorktreeGithubFixture(page);
  const pullDetail = await openLinkedWorktreePull(page);
  await pullDetail.getByRole("button", { name: "Open files for PR #1983" }).click();

  const tree = page.locator(
    "caffold-github-pull-files-tree caffold-file-tree",
  );
  await expect(tree).toBeVisible();
  await expect(
    tree.locator(`button[data-file-tree-path="${PULL_ROOT_FILE_PATH}"]`),
  ).toBeVisible();
  expect(await rootPullTreeNames(tree)).toEqual(["src", "README.md"]);
  expect(fixture.counts.pullFiles).toBe(1);
  await expect(tree.locator(".file-tree-scroll")).toHaveCSS("direction", "ltr");

  const settingsModule = await importPageModule(page, "/assets/settings.js");
  await settingsModule.evaluate((settings) => {
    settings.setFileSortMode("name");
    settings.setFileTreeDirection("rtl");
  });
  expect(await rootPullTreeNames(tree)).toEqual(["README.md", "src"]);
  await expect(tree.locator(".file-tree-scroll")).toHaveCSS("direction", "rtl");
  expect(fixture.counts.pullFiles).toBe(1);
});

test("preserves Issue Start Task setup, focus return, and created Task selection", { tag: "@server-steady" }, async ({ page }) => {
  const fixture = await installLinkedWorktreeGithubFixture(page);
  const issueDetail = await openLinkedWorktreeIssue(page);
  const opener = issueDetail.getByRole("button", {
    name: "Start Task for issue #1984",
  });
  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");

  await opener.focus();
  await page.keyboard.press("f");
  const openerHint = actionHintDialog(page);
  const issueStartHint = openerHint.getByRole("button", {
    name: / — Start Task for issue #1984$/,
  });
  await expect(issueStartHint).toBeVisible();
  const issueStartCode = await issueStartHint.getAttribute(
    "data-action-hint-code",
  );
  expect(issueStartCode).toBeTruthy();
  await page.keyboard.type(issueStartCode.toLowerCase());
  await expect(openerHint).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("select[name='baseRef']")).toHaveValue("origin/main");
  // Base branch draws as a form field with its chevron over its end.
  expect(await dialog.locator("select[name='baseRef']").evaluate((select) => ({
    host: select.parentElement.localName,
    appearance: getComputedStyle(select).appearance,
    height: Math.round(select.getBoundingClientRect().height),
    chevron: select.parentElement.shadowRoot.querySelector(".select-chevron").getClientRects().length,
  }))).toEqual({ host: "caffold-select", appearance: "none", height: 32, chevron: 1 });
  await expect(dialog.getByRole("button", { name: "Start Task" })).toBeEnabled();

  await dialog.getByRole("button", { name: "Cancel", exact: true }).focus();
  await page.keyboard.press("f");
  const dialogHint = actionHintDialog(page);
  await expect(
    dialogHint.getByRole("button", { name: / — Start Task$/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialogHint).toBeHidden();
  await expect(dialog).toBeVisible();

  const modelButton = dialog.locator(".task-model-button");
  const modelPopover = dialog.locator(".task-model-popover");
  await modelButton.click();
  await expect(modelPopover).toBeVisible();
  await page.keyboard.press("f");
  let hint = actionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — GPT-5\.6-Sol.*Selected$/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await expect(modelPopover).toBeHidden();

  const permissionButton = dialog.locator(".task-permission-button");
  const permissionPopover = dialog.locator(".task-permission-popover");
  await permissionButton.click();
  await expect(permissionPopover).toBeVisible();
  await page.keyboard.press("f");
  hint = actionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — Approve for me.*Selected$/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await expect(permissionPopover).toBeHidden();

  await dialog.evaluate((element) => element.close("cancel"));
  await expect(dialog).toBeHidden();
  await expect(permissionPopover).toBeHidden();
  await expect(opener).toBeFocused();

  await opener.click();
  await dialog.locator("select[name='baseRef']").selectOption("main");
  const start = dialog.getByRole("button", { name: "Start Task" });
  await expect(start).toBeEnabled();
  await start.click();

  await expect.poll(() => fixture.counts.taskCreates).toBe(1);
  const request = fixture.requests.taskCreates[0];
  expect(request.cwd).toBe(WORKTREE_ROOT);
  expect(request.titleSource).toContain("--- BEGIN UNTRUSTED ISSUE DATA ---");
  expect(request.titleSource).toContain("Selected base ref: main");
  expect(request.titleSource).toContain(
    "First, use rename_current_task to give this Task",
  );
  expect(request.titleSource).not.toContain("rename_current_thread");
  expect(request.titleSource).toContain('baseRef exactly "main"');
  expect(request.titleSource).toContain("includeChanges set to false");
  expect(request.titleSource).toContain("Omit continueWith.");
  await expect.poll(() => fixture.counts.taskPrompts).toBe(1);
  expect(fixture.requests.taskPrompts[0]).toMatchObject({
    prompt: request.titleSource,
    activeTurnId: null,
    setupOnly: true,
  });
  await expect(page).toHaveURL(`/tasks/${CREATED_THREAD_ID}`);
});

test("holds Start Task while the chosen model's permission modes are still arriving", { tag: "@server-changes" }, async ({ page }) => {
  const fixture = await installLinkedWorktreeGithubFixture(page);
  const secondModel = {
    ...AGENT_MODELS_FIXTURE.models[0],
    model: "gpt-5.6-luna",
    displayName: "GPT-5.6-Luna",
    isDefault: false,
  };
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        ...AGENT_MODELS_FIXTURE,
        models: [...AGENT_MODELS_FIXTURE.models, secondModel],
      },
    })
  );

  // The chosen model's list is held until the test lets it go, and the test
  // learns when that request has gone out.
  const asked = Promise.withResolvers();
  const answered = Promise.withResolvers();
  await page.route(/\/api\/agent\/permissions(?:\?|$)/, async (route) => {
    const model = new URL(route.request().url()).searchParams.get("model");
    if (model === secondModel.model) {
      asked.resolve();
      await answered.promise;
    }
    return route.fulfill({ json: TASK_PERMISSION_FIXTURE });
  });

  const issueDetail = await openLinkedWorktreeIssue(page);
  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");
  const start = dialog.getByRole("button", { name: "Start Task" });
  const modelButton = dialog.locator(".task-model-button");
  const modelPopover = dialog.locator(".task-model-popover");
  const permissionButton = dialog.locator(".task-permission-button");

  await issueDetail.getByRole("button", {
    name: "Start Task for issue #1984",
  }).click();
  await expect(start).toBeEnabled();
  await expect(permissionButton).toContainText("Auto review");

  await modelButton.click();
  await dialog.locator(
    `.task-model-option[data-model="${secondModel.model}"]`,
  ).click();
  await modelButton.click();
  await expect(modelPopover).toBeHidden();
  await asked.promise;
  await expect(start).toBeDisabled();
  // The same submission, made without the button, is held while the list is
  // out and goes through once it has arrived.
  const submit = () =>
    dialog.evaluate((element) => {
      const owner = element.getRootNode().host;
      owner.submit();
      return owner.pending;
    });
  expect(await submit()).toBe(false);

  answered.resolve();
  await expect(start).toBeEnabled();
  await expect(permissionButton).not.toHaveAttribute("aria-busy");
  expect(await submit()).toBe(true);

  await expect.poll(() => fixture.counts.taskCreates).toBe(1);
  expect(fixture.requests.taskCreates[0]).toMatchObject({
    model: secondModel.model,
    permissionMode: "approveForMe",
  });
});

test("owns Issue Task Start Hint, native select, Editing Escape, and Scroll contexts", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await installLinkedWorktreeGithubFixture(page);
  const issueDetail = await openLinkedWorktreeIssue(page);
  const opener = issueDetail.getByRole("button", {
    name: "Start Task for issue #1984",
  });
  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  const select = dialog.locator("select[name='baseRef']");

  await opener.click();
  await expect(dialog).toBeVisible();
  await expect(select).toHaveValue("origin/main");
  await expect(dialog.getByRole("button", { name: "Start Task" })).toBeEnabled();
  await cancel.focus();
  await page.keyboard.press("f");
  let hint = actionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(hint.locator('[data-action-hint-code="M"]')).toHaveAttribute(
    "aria-label",
    / — Choose model/,
  );
  for (const name of [
    / — Cancel$/,
    / — Start Task$/,
    / — Choose approval mode$/,
    / — Choose Base branch$/,
  ]) {
    await expect(hint.getByRole("button", { name })).toBeVisible();
  }
  await captureReviewScreenshot(
    page,
    testInfo,
    "github-issue-task-start-action-hints",
  );

  await page.keyboard.press("m");
  const modelPopover = dialog.locator(".task-model-popover");
  await expect(modelPopover).toBeVisible();
  hint = popoverActionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — GPT-5\.6-Sol.*Selected$/ }),
  ).toBeVisible();
  await expect(hint.getByRole("button", { name: / — Start Task$/ }))
    .toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await expect(modelPopover).toBeHidden();

  await cancel.focus();
  await page.keyboard.press("f");
  hint = actionHintDialog(page);
  const permissionHint = hint.getByRole("button", {
    name: / — Choose approval mode$/,
  });
  const permissionCode = await permissionHint.getAttribute(
    "data-action-hint-code",
  );
  expect(permissionCode).toBeTruthy();
  await page.keyboard.type(permissionCode.toLowerCase());
  const permissionPopover = dialog.locator(".task-permission-popover");
  await expect(permissionPopover).toBeVisible();
  hint = popoverActionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — Approve for me.*Selected$/ }),
  ).toBeVisible();
  await expect(hint.getByRole("button", { name: / — Choose Base branch$/ }))
    .toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await expect(permissionPopover).toBeHidden();

  await cancel.focus();
  await page.keyboard.press("f");
  hint = actionHintDialog(page);
  const baseHint = hint.getByRole("button", {
    name: / — Choose Base branch$/,
  });
  expect(await actionHintBadgePresentation(baseHint)).toEqual({
    backgroundMatches: true,
    borderVisible: true,
    colorMatches: true,
    hasBlockPadding: true,
    position: "absolute",
  });
  const baseCode = await baseHint.getAttribute("data-action-hint-code");
  expect(baseCode).toBeTruthy();
  await page.keyboard.type(baseCode.toLowerCase());
  await expect(hint).toBeHidden();
  await expect(select).toBeFocused();
  await expect.poll(() => select.evaluate((element) => element.matches(":open")))
    .toBe(true);

  await page.keyboard.press("f");
  await expect(actionHintDialog(page)).toBeHidden();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(() => select.evaluate((element) => element.matches(":open")))
    .toBe(false);
  await expect(dialog).toBeVisible();
  await cancel.focus();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  await opener.click();
  await expect(dialog).toBeVisible();
  await expect(select).toHaveValue("origin/main");
  const body = dialog.locator(".form-dialog-body");
  const hud = dialog.locator(
    "dialog > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );
  await expect.poll(() => body.evaluate(
    (element) => element.scrollHeight <= element.clientHeight + 1,
  )).toBe(true);
  await cancel.focus();
  await page.keyboard.press("s");
  await expect(hud).toBeHidden();

  await body.evaluate((element) => {
    element.style.height = "120px";
    element.style.maxHeight = "120px";
  });
  await expect.poll(() => body.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await cancel.focus();
  await page.keyboard.press("s");
  await expect(hud).toContainText("Scroll: Start Task for #1984");
  await page.keyboard.press("j");
  await expect.poll(() => body.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(hud).toBeHidden();
  await expect(dialog).toBeVisible();
  await body.evaluate((element) => {
    if (element.scrollTop === 0) {
      return;
    }
    return new Promise((resolve) => {
      element.addEventListener("scroll", () => resolve(), { once: true });
      element.scrollTop = 0;
    });
  });

  await select.evaluate((element) => {
    element.showPicker = () => {
      throw new DOMException("Picker blocked by fixture", "NotAllowedError");
    };
  });
  await cancel.focus();
  await page.keyboard.press("f");
  hint = actionHintDialog(page);
  const fallbackHint = hint.getByRole("button", {
    name: / — Choose Base branch$/,
  });
  const fallbackCode = await fallbackHint.getAttribute("data-action-hint-code");
  expect(fallbackCode).toBeTruthy();
  await page.keyboard.type(fallbackCode.toLowerCase());
  await expect(hint).toBeHidden();
  await expect(select).toBeFocused();
  expect(await select.evaluate((element) => element.matches(":open"))).toBe(false);
  await select.evaluate((element) => {
    delete element.showPicker;
  });
  await page.keyboard.press("Escape");
  await expect(formDialogWindow(dialog)).toBeFocused();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("starts a Task from a Section-scoped GitHub Issue", { tag: "@server-steady" }, async ({ page }) => {
  const fixture = await installLinkedWorktreeGithubFixture(page, {
    sectionComposerSettings: {
      model: "gpt-5.6-sol",
      effort: "xhigh",
      speed: "priority",
    },
  });
  await page.goto(
    "/?section=fixture-section-1&surface=github&tool=issues&number=1984",
  );

  await expect(
    page.locator("caffold-section-detail-summary h2"),
  ).toHaveText(WORKTREE_ROOT.split("/").at(-1));
  const issueDetail = page.locator("caffold-github-issue-detail-page");
  await expect(issueDetail).toContainText("Fresh Task-owned Issue detail");
  const opener = issueDetail.getByRole("button", {
    name: "Start Task for issue #1984",
  });
  await opener.click();

  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");
  await expect(dialog).toBeVisible();
  await expect.poll(() =>
    dialog.locator("caffold-turn-options").evaluate((options) =>
      options.submissionOptions()
    )
  ).toMatchObject({
    model: "gpt-5.6-sol",
    effort: "xhigh",
    speed: "priority",
  });
  await dialog.locator("select[name='baseRef']").selectOption("main");
  await dialog.getByRole("button", {
    name: "Start Task",
    exact: true,
  }).click();

  await expect.poll(() => fixture.counts.taskCreates).toBe(1);
  expect(fixture.requests.taskCreates[0].cwd).toBe(WORKTREE_ROOT);
  expect(fixture.requests.taskCreates[0]).toMatchObject({
    model: "gpt-5.6-sol",
    effort: "xhigh",
    speed: "priority",
  });
  expect(fixture.requests.taskCreates[0].titleSource).toContain(
    "--- BEGIN UNTRUSTED ISSUE DATA ---",
  );
  await expect(page).toHaveURL(`/tasks/${CREATED_THREAD_ID}`);
});

test("names the tools a Claude Task actually has in its issue setup prompt", { tag: "@server-steady" }, async ({ page }) => {
  const fixture = await installLinkedWorktreeGithubFixture(page, {
    sectionComposerSettings: { model: "claude-opus-5" },
  });
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: [
          {
            provider: "codex",
            model: "gpt-5.6-sol",
            displayName: "GPT-5.6-Sol",
            description: "Latest frontier agentic coding model.",
            isDefault: true,
            defaultEffort: "low",
            efforts: ["low", "medium", "high"],
            speeds: [{ id: "priority", name: "Fast", description: null }],
          },
          {
            provider: "claude",
            model: "claude-opus-5",
            displayName: "Claude Opus 5",
            description: "Anthropic's frontier agentic coding model.",
            isDefault: false,
            defaultEffort: "medium",
            efforts: ["low", "medium", "high"],
            speeds: [],
          },
        ],
        unavailable: [],
      },
    }),
  );
  await page.goto(
    "/?section=fixture-section-1&surface=github&tool=issues&number=1984",
  );

  const issueDetail = page.locator("caffold-github-issue-detail-page");
  const opener = issueDetail.getByRole("button", {
    name: "Start Task for issue #1984",
  });
  await opener.click();
  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");
  await expect(dialog).toBeVisible();
  await expect.poll(() =>
    dialog.locator("caffold-turn-options").evaluate((options) =>
      options.submissionOptions()
    )
  ).toMatchObject({ model: "claude-opus-5", provider: "claude" });
  await dialog.locator("select[name='baseRef']").selectOption("main");
  await dialog.getByRole("button", { name: "Start Task" }).click();

  await expect.poll(() => fixture.counts.taskCreates).toBe(1);
  const request = fixture.requests.taskCreates[0];
  expect(request.provider).toBe("claude");
  expect(request.titleSource).toContain(
    "First, use mcp__caffold__rename_current_task to give this Task",
  );
  expect(request.titleSource).toContain(
    'call mcp__caffold__isolate_current_task with that branchName, baseRef exactly "main"',
  );
  expect(request.titleSource).not.toContain("rename_current_thread");
  await expect(page).toHaveURL(`/tasks/${CREATED_THREAD_ID}`);
});

test("names the tools a Grok Task actually has in its issue setup prompt", { tag: "@server-steady" }, async ({ page }) => {
  const fixture = await installLinkedWorktreeGithubFixture(page, {
    sectionComposerSettings: { model: "grok-4.5" },
  });
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: [
          {
            provider: "codex",
            model: "gpt-5.6-sol",
            displayName: "GPT-5.6-Sol",
            description: "Latest frontier agentic coding model.",
            isDefault: true,
            defaultEffort: "low",
            efforts: ["low", "medium", "high"],
            speeds: [{ id: "priority", name: "Fast", description: null }],
          },
          {
            provider: "grok",
            model: "grok-4.5",
            displayName: "Grok 4.5",
            description: "Grok 4.5",
            isDefault: false,
            defaultEffort: "xhigh",
            efforts: ["low", "medium", "high", "xhigh"],
            speeds: [],
            supportsAutoMode: true,
          },
        ],
        unavailable: [],
      },
    }),
  );
  await page.goto(
    "/?section=fixture-section-1&surface=github&tool=issues&number=1984",
  );

  const issueDetail = page.locator("caffold-github-issue-detail-page");
  await issueDetail.getByRole("button", { name: "Start Task for issue #1984" }).click();
  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");
  await expect(dialog).toBeVisible();
  await expect.poll(() =>
    dialog.locator("caffold-turn-options").evaluate((options) =>
      options.submissionOptions()
    )
  ).toMatchObject({ model: "grok-4.5", provider: "grok" });
  await dialog.locator("select[name='baseRef']").selectOption("main");
  await dialog.getByRole("button", { name: "Start Task" }).click();

  await expect.poll(() => fixture.counts.taskCreates).toBe(1);
  const request = fixture.requests.taskCreates[0];
  expect(request.provider).toBe("grok");
  expect(request.titleSource).toContain(
    "First, use caffold__rename_current_task to give this Task",
  );
  expect(request.titleSource).toContain(
    'call caffold__isolate_current_task with that branchName, baseRef exactly "main"',
  );
  await expect(page).toHaveURL(`/tasks/${CREATED_THREAD_ID}`);
});

test("starts a same-repository PR Task from the exact prepared head", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  const fixture = await installLinkedWorktreeGithubFixture(page);
  const pullDetail = await openLinkedWorktreePull(page);
  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");

  const opener = pullDetail.getByRole("button", {
    name: "Start Task for pull request #1983",
  });
  await opener.focus();
  await page.keyboard.press("f");
  const openerHint = actionHintDialog(page);
  await expect(
    openerHint.getByRole("button", { name: / — Open files for PR #1983$/ }),
  ).toBeVisible();
  const pullStartHint = openerHint.getByRole("button", {
    name: / — Start Task for pull request #1983$/,
  });
  await expect(pullStartHint).toBeVisible();
  const pullStartCode = await pullStartHint.getAttribute(
    "data-action-hint-code",
  );
  expect(pullStartCode).toBeTruthy();
  await page.keyboard.type(pullStartCode.toLowerCase());
  await expect(openerHint).toBeHidden();
  await expect(dialog).toBeVisible();

  await expect(dialog.locator('[data-pull-ref="base"]')).toContainText(
    "gluesql/gluesql:main @ 111111111111",
  );
  await expect(dialog.locator('[data-pull-ref="head"]')).toContainText(
    "gluesql/gluesql:query-plan-limit-offset @ 222222222222",
  );
  await expect(dialog.locator("select[name='baseRef']")).toBeHidden();
  await expect(dialog.getByRole("button", { name: "Start Task" })).toBeEnabled();
  await expect.poll(() => page.locator("caffold-github-task-start-dialog").evaluate(
    (element) => element.keyboardNavigationContexts()[0]?.scroll.surfaces
      .map(({ label }) => label),
  )).toContain("Pull request base and head relationship");
  await captureReviewScreenshot(page, testInfo, "github-pr-start-task-dialog");

  await dialog.getByRole("button", { name: "Cancel", exact: true }).focus();
  await page.keyboard.press("f");
  const hint = actionHintDialog(page);
  const startHint = hint.getByRole("button", { name: / — Start Task$/ });
  const startCode = await startHint.getAttribute("data-action-hint-code");
  expect(startCode).toBeTruthy();
  await page.keyboard.type(startCode.toLowerCase());
  await expect(hint).toBeHidden();

  await expect.poll(() => fixture.counts.taskCreates).toBe(1);
  expect(fixture.requests.pullHeads).toEqual([{
    path: WORKTREE_ROOT,
    number: 1983,
    headOid: PULL_HEAD_OID,
    baseRepository: "gluesql/gluesql",
  }]);
  const prompt = fixture.requests.taskCreates[0].titleSource;
  expect(prompt).toContain("First, use rename_current_task to give this Task");
  expect(prompt).not.toContain("rename_current_thread");
  expect(prompt).toContain(`Head: gluesql/gluesql:query-plan-limit-offset @ ${PULL_HEAD_OID}`);
  expect(prompt).toContain(
    `Prepared local head ref: refs/caffold/github/pulls/1983/${PULL_HEAD_OID}`,
  );
  expect(prompt).toContain("Please preserve the review workflow.");
  expect(prompt).toContain("Use the exact head.");
  expect(prompt).toContain("do not review, analyze, or implement");
  expect(prompt).not.toContain("Review PR versus Continue work");
  await expect(page).toHaveURL(`/tasks/${CREATED_THREAD_ID}`);
});

test("keeps long PR refs in one shared horizontal scroll with sticky labels", { tag: "@all-viewports" }, async ({ page }) => {
  await installLinkedWorktreeGithubFixture(page, {
    headRefName:
      "perf/memory-storage-lazy-scan-with-an-intentionally-long-review-branch-name",
    headRepository: {
      nameWithOwner: "contributor-with-a-long-name/gluesql-experimental-fork",
      url: "https://github.com/contributor-with-a-long-name/gluesql-experimental-fork",
    },
  });
  const pullDetail = await openLinkedWorktreePull(page);
  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");

  await pullDetail.getByRole("button", {
    name: "Start Task for pull request #1983",
  }).click();
  const relationship = dialog.locator("caffold-github-pull-task-source dl");
  await expect(relationship).toHaveAttribute("tabindex", "0");
  await expect(relationship.locator("dd").first()).toHaveCSS("white-space", "nowrap");

  const before = await relationship.evaluate((element) => {
    const [baseRow, headRow] = element.querySelectorAll(":scope > div");
    return {
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      baseLabelLeft: baseRow.querySelector("dt").getBoundingClientRect().left,
      headLabelLeft: headRow.querySelector("dt").getBoundingClientRect().left,
      baseValueLeft: baseRow.querySelector("dd").getBoundingClientRect().left,
      headValueLeft: headRow.querySelector("dd").getBoundingClientRect().left,
    };
  });
  expect(before.scrollWidth).toBeGreaterThan(before.clientWidth);

  await relationship.evaluate((element) => {
    element.scrollLeft = 120;
  });
  await expect.poll(() => relationship.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  const after = await relationship.evaluate((element) => {
    const [baseRow, headRow] = element.querySelectorAll(":scope > div");
    return {
      scrollLeft: element.scrollLeft,
      baseLabelLeft: baseRow.querySelector("dt").getBoundingClientRect().left,
      headLabelLeft: headRow.querySelector("dt").getBoundingClientRect().left,
      baseValueLeft: baseRow.querySelector("dd").getBoundingClientRect().left,
      headValueLeft: headRow.querySelector("dd").getBoundingClientRect().left,
    };
  });

  expect(after.baseLabelLeft).toBeCloseTo(before.baseLabelLeft, 0);
  expect(after.headLabelLeft).toBeCloseTo(before.headLabelLeft, 0);
  expect(before.baseValueLeft - after.baseValueLeft).toBeCloseTo(after.scrollLeft, 0);
  expect(before.headValueLeft - after.headValueLeft).toBeCloseTo(after.scrollLeft, 0);
});

test("starts a fork PR Task through the base repository pull ref", { tag: "@server-steady" }, async ({ page }) => {
  const fixture = await installLinkedWorktreeGithubFixture(page, {
    headRepository: {
      nameWithOwner: "contributor/gluesql",
      url: "https://github.com/contributor/gluesql",
    },
  });
  const pullDetail = await openLinkedWorktreePull(page);
  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");

  await pullDetail.getByRole("button", {
    name: "Start Task for pull request #1983",
  }).click();
  await expect(dialog.locator('[data-pull-ref="base"]')).toContainText(
    "gluesql/gluesql:main",
  );
  await expect(dialog.locator('[data-pull-ref="head"]')).toContainText(
    "contributor/gluesql:query-plan-limit-offset",
  );
  await dialog.getByRole("button", { name: "Start Task" }).click();

  await expect.poll(() => fixture.counts.taskCreates).toBe(1);
  expect(fixture.requests.pullHeads[0]).toEqual({
    path: WORKTREE_ROOT,
    number: 1983,
    headOid: PULL_HEAD_OID,
    baseRepository: "gluesql/gluesql",
  });
  expect(fixture.requests.taskCreates[0].titleSource).toContain(
    `Head: contributor/gluesql:query-plan-limit-offset @ ${PULL_HEAD_OID}`,
  );
});

test("keeps PR Task setup recoverable when the canonical head is unavailable", { tag: "@server-changes" }, async ({ page }) => {
  const fixture = await installLinkedWorktreeGithubFixture(page);
  fixture.controls.pullHeadFailure = {
    status: 502,
    code: "github_pull_head_unavailable",
    message: "Pull request head is unavailable. Refresh the PR details and try again.",
  };
  const pullDetail = await openLinkedWorktreePull(page);
  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");

  await pullDetail.getByRole("button", {
    name: "Start Task for pull request #1983",
  }).click();
  await dialog.getByRole("button", { name: "Start Task" }).click();
  await expect(dialog).toContainText("Pull request head is unavailable");
  await expect(dialog).toBeVisible();
  expect(fixture.counts.taskCreates).toBe(0);

  fixture.controls.pullHeadFailure = null;
  await dialog.getByRole("button", { name: "Start Task" }).click();
  await expect.poll(() => fixture.counts.taskCreates).toBe(1);
});

test("requires an explicit PR refresh after the head moves", { tag: "@server-changes" }, async ({ page }) => {
  const movedOid = "3333333333333333333333333333333333333333";
  const fixture = await installLinkedWorktreeGithubFixture(page);
  fixture.controls.pullHeadFailure = {
    status: 409,
    code: "github_pull_head_stale",
    message: `Pull request head moved from ${PULL_HEAD_OID} to ${movedOid}. Refresh the PR details before starting a Task.`,
  };
  const pullDetail = await openLinkedWorktreePull(page);
  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");

  await pullDetail.getByRole("button", {
    name: "Start Task for pull request #1983",
  }).click();
  await dialog.getByRole("button", { name: "Start Task" }).click();
  await expect(dialog).toContainText("Pull request head moved");
  expect(fixture.counts.taskCreates).toBe(0);

  fixture.pull.headRefOid = movedOid;
  fixture.controls.pullHeadFailure = null;
  await dialog.getByRole("button", { name: "Cancel", exact: true }).focus();
  await dialog.getByRole("button", { name: "Refresh PR" }).scrollIntoViewIfNeeded();
  await page.keyboard.press("f");
  const hint = actionHintDialog(page);
  const refreshHint = hint.getByRole("button", { name: / — Refresh PR$/ });
  await expect(refreshHint).toBeVisible();
  await expect(hint.getByRole("button", { name: / — Choose Base branch$/ }))
    .toHaveCount(0);
  const refreshCode = await refreshHint.getAttribute("data-action-hint-code");
  expect(refreshCode).toBeTruthy();
  await page.keyboard.type(refreshCode.toLowerCase());
  await expect(hint).toBeHidden();
  await expect(dialog.locator('[data-pull-ref="head"]')).toContainText(
    "@ 333333333333",
  );

  await dialog.getByRole("button", {
    name: "Start Task",
    exact: true,
  }).click();
  await expect.poll(() => fixture.counts.taskCreates).toBe(1);
  expect(fixture.requests.pullHeads.at(-1).headOid).toBe(movedOid);
});

test("invalidates a pending GitHub Task start when the GitHub surface deactivates", { tag: "@server-changes" }, async ({
  page,
}) => {
  const fixture = await installLinkedWorktreeGithubFixture(page);
  let releasePullHead;
  fixture.controls.pullHeadGate = new Promise((resolve) => {
    releasePullHead = resolve;
  });
  const pullDetail = await openLinkedWorktreePull(page);
  const dialog = page.locator("caffold-github-task-start-dialog caffold-form-dialog");

  await pullDetail.getByRole("button", {
    name: "Start Task for pull request #1983",
  }).click();
  await dialog.getByRole("button", { name: "Start Task" }).click();
  await expect(formDialogWindow(dialog)).toHaveAttribute("aria-busy", "true");
  await page.locator("caffold-task-github-layout").evaluate((layout) => layout.deactivate());
  await expect(dialog).toBeHidden();

  releasePullHead();
  await expect.poll(() => fixture.counts.pullHeads).toBe(1);
  await page.waitForTimeout(50);
  expect(fixture.counts.taskCreates).toBe(0);
});

test("reloads a Task-scoped GitHub route from canonical Task context", { tag: "@all-viewports" }, async ({ page }) => {
  const fixture = await installLinkedWorktreeGithubFixture(page);
  await page.goto(`/tasks/${THREAD_ID}/github/pulls`);
  const pullsPage = page.locator("caffold-github-pulls-list-page");
  const domainHeader = page.locator(
    "caffold-task-github-layout > .task-github-surface > .task-domain-header",
  );
  await expect(domainHeader.locator("h2")).toHaveText("Pull Requests");
  await expect(domainHeader.locator(".task-domain-subtitle")).toHaveText(
    "gluesql/gluesql · 53 PRs",
  );

  const domainHeaderGeometry = await domainHeader.evaluate((header, [taskHeader, taskTitle, taskInfo]) => {
    const headerStyle = getComputedStyle(header);
    const taskHeaderStyle = getComputedStyle(taskHeader);
    const domainTitleStyle = getComputedStyle(
      header.querySelector(".task-domain-title h2"),
    );
    const taskTitleStyle = getComputedStyle(taskTitle);
    return {
      height: header.getBoundingClientRect().height,
      minimumHeight: Number.parseFloat(headerStyle.minHeight),
      paddingMatchesTask:
        Math.abs(
          Number.parseFloat(headerStyle.paddingRight) -
            Number.parseFloat(taskHeaderStyle.paddingRight),
        ) <= 1,
      edgeMatchesTask: (() => {
        const back = header.querySelector(".task-domain-back");
        const lead = back.checkVisibility()
          ? back.getBoundingClientRect().left +
            Number.parseFloat(getComputedStyle(back, "::before").left)
          : header.querySelector(".task-domain-title").getBoundingClientRect().left;
        const info = taskInfo.getBoundingClientRect();
        const taskEnd =
          taskHeader.getBoundingClientRect().right -
          (info.right - Number.parseFloat(getComputedStyle(taskInfo, "::before").right));
        return Math.abs(lead - header.getBoundingClientRect().left - taskEnd) <= 0.1;
      })(),
      titleSizeMatchesTask:
        Math.abs(
          Number.parseFloat(domainTitleStyle.fontSize) -
            Number.parseFloat(taskTitleStyle.fontSize),
        ) <= 0.1,
    };
  }, await elementHandles(page.locator("caffold-detail-layout"), [
    ".detail-layout-summary",
    ".task-detail-heading > h2",
    ".task-detail-info-button",
  ]));
  expect(domainHeaderGeometry.height).toBeCloseTo(
    domainHeaderGeometry.minimumHeight,
    0,
  );
  expect(domainHeaderGeometry).toMatchObject({
    paddingMatchesTask: true,
    edgeMatchesTask: true,
    titleSizeMatchesTask: true,
  });

  await expect(pullsPage.locator(".github-pulls-panel > header")).toHaveCount(0);
  await expect(pullsPage).toContainText("Reject unsupported table function arguments");
  await expect(page.locator("caffold-task-workspace")).toBeVisible();
  await expect(page.locator("caffold-review-workspace")).toHaveCount(0);
  expect(fixture.counts.pulls).toBe(1);

  await page.reload();
  await expect(pullsPage).toContainText("Reject unsupported table function arguments");
  await expect.poll(() => fixture.counts.pulls).toBe(2);
});

test("folds the PR file tree into the drawer strip while a diff is open", { tag: "@foldable" }, async ({
  page,
}) => {
  await installLinkedWorktreeGithubFixture(page);
  const filesUrl = `/tasks/${THREAD_ID}/github/pulls/1983/files`;
  const files = page.locator("caffold-github-pull-files-page");
  const tree = files.locator("caffold-github-pull-files-tree");
  const strip = files.locator("caffold-split-view .split-view-strip");

  await page.goto(`${filesUrl}?file=src%2Freview.rs`);
  await expect(page.locator("caffold-diff-viewer")).toContainText(
    "new Task-owned review",
  );
  await expect(tree).toBeHidden();
  const count = Number.parseInt(
    await files.locator(".github-pull-files-count").textContent(),
    10,
  );
  await expect(strip).toHaveText(`Changes ${count}`);
  await expect(files.getByRole("button", { name: "Back to PR files" })).toBeHidden();
  const order = await files.locator('button[data-file-tree-kind="file"]').evaluateAll(
    (buttons) => buttons.map((button) => button.dataset.fileTreePath),
  );
  const other = order.find((path) => !path.endsWith("src/review.rs"));
  await expect(files.getByRole("navigation", { name: "Changed files" })).toContainText(
    other.split("/").at(-1),
  );

  await strip.click();
  await expect(tree).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tree).toBeHidden();
  await expect(strip).toBeFocused();

  await strip.click();
  await expect(tree).toBeVisible();
  await tree.locator(`button[data-file-tree-path="${PULL_FILE_PATH}"]`).click();
  await expect(tree).toBeHidden();
  await expect(files.locator("caffold-diff-viewer")).toContainText("new Task-owned review");
  await expect(strip).toBeFocused();
});

test("keeps a phone's Task header and GitHub row over an open PR file, its heading in one row", { tag: "@phone" }, async ({
  page,
}) => {
  await installLinkedWorktreeGithubFixture(page);
  const files = page.locator("caffold-github-pull-files-page");
  await page.goto(`/tasks/${THREAD_ID}/github/pulls/1983/files?file=src%2Freview.rs`);
  await expect(page.locator("caffold-diff-viewer")).toContainText("new Task-owned review");
  await expect(page.locator("caffold-detail-layout")).not.toHaveAttribute("data-file-open", "");
  await expect(page.locator(".detail-layout-summary")).toBeVisible();
  await expect(
    page.locator("caffold-task-github-layout > .task-github-surface > .task-domain-header"),
  ).toBeVisible();

  const fileBack = files.getByRole("button", { name: "Back to PR files" });
  await expect(fileBack).toBeVisible();
  // One row: Back, the path, and the file's buttons, shorter than two touch
  // targets.
  const heading = await files
    .locator("caffold-review-file-viewer .viewer-panel > header")
    .boundingBox();
  expect(heading.height).toBeLessThan(2 * (await fileBack.boundingBox()).height);

  await fileBack.click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls/1983/files`);
});

test("heads PR Files' list and an open file as tall as Git's headings, their controls inside", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installLinkedWorktreeGithubFixture(page);
  await page.route(/\/api\/git\/log(?:\?|$)/, (route) => route.fulfill({
    json: {
      repository: { rootPath: WORKTREE_ROOT, branch: "query-plan-limit-offset", dirty: false },
      commits: [],
      page: 1,
      perPage: 50,
      totalCommits: 0,
      totalPages: 1,
      hasPrevious: false,
      hasNext: false,
    },
  }));

  // A heading's height and the controls in its row that run past its top or
  // bottom.
  const heading = (header, row) => header.evaluate((element, row) => {
    const bounds = element.getBoundingClientRect();
    const outside = [...element.querySelector(row).children]
      .filter((control) => control.getClientRects().length > 0)
      .filter((control) => {
        const box = control.getBoundingClientRect();
        return box.top < bounds.top - 0.5 || box.bottom > bounds.bottom + 0.5;
      })
      .map((control) => control.className);
    return { height: bounds.height, outside };
  }, row);

  await page.goto(`/tasks/${THREAD_ID}/git/log`);
  const logHeading = page.locator("caffold-git-log-list-page .log-list-panel > header");
  await expect(logHeading).toBeVisible();
  const level = { height: (await logHeading.boundingBox()).height, outside: [] };

  const filesUrl = `/tasks/${THREAD_ID}/github/pulls/1983/files`;
  const files = page.locator("caffold-github-pull-files-page");
  const listHeading = files.locator("caffold-github-pull-files-tree .github-pull-files-panel > header");
  const fileRow = files.locator(`button[data-file-tree-path="${PULL_FILE_PATH}"]`);
  await page.goto(filesUrl);
  await expect(fileRow).toBeVisible();
  expect(await heading(listHeading, ".github-pull-files-title-row")).toEqual(level);

  await fileRow.click();
  await expect(page.locator("caffold-diff-viewer")).toContainText("new Task-owned review");
  const fileHeading = files.locator("caffold-review-file-viewer .viewer-panel > header");
  expect(await heading(fileHeading, ".viewer-title-row")).toEqual(level);

  if (testInfo.project.name === "phone") {
    await files.getByRole("button", { name: "Back to PR files" }).click();
  } else {
    await page.goBack();
  }
  await expect(page).toHaveURL(filesUrl);
  await expect(fileRow).toBeVisible();
  expect(await heading(listHeading, ".github-pull-files-title-row")).toEqual(level);
});

test("collapses the PR file tree from the corner toggle only while a diff is open", { tag: "@desktop" }, async ({
  page,
}) => {
  await installLinkedWorktreeGithubFixture(page);
  const filesUrl = `/tasks/${THREAD_ID}/github/pulls/1983/files`;
  const toggle = page.locator("caffold-task-workspace .task-workspace-side-pane-toggle");
  const files = page.locator("caffold-github-pull-files-page");
  const tree = files.locator("caffold-github-pull-files-tree");

  await page.goto(filesUrl);
  await expect(files.locator(`button[data-file-tree-path="${PULL_FILE_PATH}"]`))
    .toBeVisible();
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAccessibleName("Hide review side panel");

  await page.goto(`${filesUrl}?file=src%2Freview.rs`);
  await expect(page.locator("caffold-diff-viewer")).toContainText(
    "new Task-owned review",
  );
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(tree).toBeHidden();
  const fills = await files.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const viewer = element.shadowRoot
      .querySelector("caffold-review-file-viewer")
      .getBoundingClientRect();
    return Math.abs(viewer.left - bounds.left) <= 1 &&
      Math.abs(viewer.width - bounds.width) <= 1;
  });
  expect(fills).toBe(true);

  await page.reload();
  await expect(page.locator("caffold-diff-viewer")).toContainText(
    "new Task-owned review",
  );
  await expect(tree).toBeHidden();

  await page.goto(filesUrl);
  await expect(tree).toBeVisible();
  await expect(toggle).toBeDisabled();
  expect(
    await page.evaluate(() =>
      window.localStorage.getItem("caffold:pane-collapsed:github-pull-files"),
    ),
  ).toBe("true");
});

test("navigates and reloads Task-scoped Issue, PR, and PR file routes", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const fixture = await installLinkedWorktreeGithubFixture(page);
  await page.goto(`/tasks/${THREAD_ID}`);

  await activateActionHintIntoPopover(page, /Open Git and GitHub$/);
  const githubPopover = page.locator(
    ".detail-layout-summary caffold-task-detail-git > .task-git-popover",
  );
  await expect(githubPopover).toBeVisible();
  const githubHint = popoverActionHintDialog(page);
  await expect(githubHint).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(githubHint).toBeHidden();
  await expect(githubPopover).toBeHidden();
  await page.locator(
    ".detail-layout-summary caffold-task-detail-git > .task-git-button",
  ).click();
  await expect(githubPopover).toBeVisible();
  await expect(githubHint).toBeHidden();

  await page.keyboard.press("s");
  await expect(
    githubPopover.locator("caffold-scroll-mode-hud .scroll-mode-status"),
  ).toBeHidden();
  await page.keyboard.press("f");
  await expect(githubHint).toBeVisible();
  await expect(
    githubHint.getByRole("button", { name: / — Pull Requests$/ }),
  ).toBeVisible();
  const issues = githubHint.getByRole("button", { name: / — Issues$/ });
  await expect(issues).toBeVisible();
  await expect.poll(() => actionHintBadgePresentation(issues)).toEqual({
    backgroundMatches: true,
    borderVisible: true,
    colorMatches: true,
    hasBlockPadding: true,
    position: "absolute",
  });
  const issuesCode = await issues.getAttribute("data-action-hint-code");
  expect(issuesCode).toBeTruthy();
  await page.keyboard.type(issuesCode.toLowerCase());
  await expect(githubPopover).toBeHidden();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/issues`);

  await page.reload();
  await expect(page.locator("caffold-github-issues-list-page")).toContainText(
    "Keep task GitHub lists fresh",
  );
  await page.locator('button[data-issue-number="1984"]').click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/issues/1984`);
  const issueDetail = page.locator("caffold-github-issue-detail-page");
  await expect(issueDetail).toContainText("Fresh Task-owned Issue detail");

  await page.goBack();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/issues`);
  await expect(page.locator("caffold-github-issues-list-page")).toContainText(
    "Keep task GitHub lists fresh",
  );
  await page.goForward();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/issues/1984`);
  await expect(issueDetail).toContainText("Fresh Task-owned Issue detail");
  await page.reload();
  await expect(issueDetail).toContainText("Fresh Task-owned Issue detail");
  expect(fixture.counts.issue).toBeGreaterThanOrEqual(3);

  await chooseLinkedWorktreeGithubList(page, "Pull Requests");
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls`);
  await activateActionHint(page, /Older pull request page$/);
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls?page=2`);
  await activateActionHint(page, /Newest pull request page$/);
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls`);

  // A page shows the same list another way, so neither page added an entry:
  // Back returns to the Issue the Pull Requests were chosen from.
  await page.goBack();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/issues/1984`);
  await page.goForward();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls`);

  await activateActionHint(
    page,
    /Open pull request #1983: Reject unsupported table function arguments$/,
  );
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls/1983`);
  const pullDetail = page.locator("caffold-github-pull-detail-page");
  await expect(pullDetail).toContainText("Task-owned Pull Request detail");
  await page.reload();
  await expect(pullDetail).toContainText("Task-owned Pull Request detail");

  const pullHints = await enterActionHints(page);
  await expect(
    pullHints.getByLabel(/Start Task for pull request #1983$/),
  ).toBeVisible();
  await expect(pullHints.getByLabel(/ — GitHub$/)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await activateActionHint(page, /Open files for PR #1983$/);
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls/1983/files`);
  const pullFile = page.locator(`button[data-file-tree-path="${PULL_FILE_PATH}"]`);
  await expect(pullFile).toBeVisible();
  await page.reload();
  await expect(pullFile).toBeVisible();

  const pullFileUrl = `/tasks/${THREAD_ID}/github/pulls/1983/files?file=src%2Freview.rs`;
  await activateActionHint(page, /Show pull request diff for src\/review\.rs$/);
  await expect(page).toHaveURL(pullFileUrl);
  await expect(page.locator("caffold-diff-viewer")).toContainText(
    "new Task-owned review",
  );
  await page.reload();
  await expect(page.locator("caffold-diff-viewer")).toContainText(
    "new Task-owned review",
  );
  expect(fixture.counts.pullFile).toBeGreaterThanOrEqual(2);

  await activateActionHintIntoPopover(page, /Show details for .*review\.rs$/);
  const fileViewer = page.locator(
    "caffold-github-pull-files-page caffold-review-file-viewer:not([hidden])",
  );
  const detailsPopover = fileViewer.locator(".file-details-popover");
  await expect(detailsPopover).toBeVisible();
  const detailsHints = popoverActionHintDialog(page);
  await expect(detailsHints.getByRole("button", { name: / — Show paths$/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detailsHints).toBeHidden();
  await expect(detailsPopover).toBeHidden();

  await fileViewer.locator(".file-details-button").click();
  await expect(detailsPopover).toBeVisible();
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}`);
  await expect(detailsPopover).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goto(pullFileUrl);
  await expect(page.locator("caffold-diff-viewer")).toContainText(
    "new Task-owned review",
  );

  const fileBack = page.getByRole("button", { name: "Back to files" });
  if (await fileBack.isVisible()) {
    await activateActionHint(page, /Back to files$/);
  } else {
    await page.goBack();
  }
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls/1983/files`);
  await expect(pullFile).toBeVisible();
  await activateActionHint(page, /Back to PR$/);
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls/1983`);
  await expect(pullDetail).toBeVisible();
  await expect(page.locator("caffold-github-pull-files-page")).toBeHidden();
  const backToPulls = page.getByRole("button", {
    name: "Back to pull requests",
  });
  await backToPulls.scrollIntoViewIfNeeded();
  await expect(backToPulls).toBeInViewport();
  await activateActionHint(page, /Back to pull requests$/);
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/pulls`);
});

test("opens and reloads a Section PR file relative to its repository", { tag: "@server-changes" }, async ({ page }) => {
  await installLinkedWorktreeGithubFixture(page);
  const pulls = "/?section=fixture-section-1&surface=github&tool=pulls";
  await page.goto(`${pulls}&number=1983&files=true`);
  const files = page.locator("caffold-github-pull-files-page");
  const file = files.getByRole("button", { name: "Show pull request diff for src/review.rs" });
  await file.click();
  await expect(page).toHaveURL(`${pulls}&file=src%2Freview.rs&number=1983&files=true`);
  const diff = files.locator("caffold-diff-viewer");
  await expect(diff).toContainText("new Task-owned review");

  await page.reload();
  await expect(diff).toContainText("new Task-owned review");

  await page.goBack();
  await expect(page).toHaveURL(`${pulls}&number=1983&files=true`);
  await expect(file).toBeVisible();
  await expect(diff).toBeHidden();
});

test("reopens Task GitHub Issues while its previous visit is still loading", { tag: "@server-changes" }, async ({ page }) => {
  await installLinkedWorktreeGithubFixture(page);
  const reads = [];
  await page.route(/\/api\/github\/issues(?:\?|$)/, (route) => {
    reads.push(route);
  });
  const issuesUrl = `/tasks/${THREAD_ID}/github/issues`;
  await page.goto(issuesUrl);
  await expect.poll(() => reads.length).toBe(1);

  await page.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(page.locator("caffold-task-review")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(issuesUrl);
  await expect.poll(() => reads.length).toBe(2);
  await reads[1].fulfill({ json: githubIssuesResponse("Issue from the return visit") });
  const issues = page.locator("caffold-github-issues-list-page");
  await expect(issues).toBeVisible();
  await expect(issues).toContainText("Issue from the return visit");

  await Promise.all([
    page.waitForEvent("requestfinished", (request) => request === reads[0].request()),
    reads[0].fulfill({ json: githubIssuesResponse("Issue from the previous visit") }),
  ]);
  await expect(issues).toContainText("Issue from the return visit");
  await expect(issues).not.toContainText("Issue from the previous visit");
});

test("rejects an inactive GitHub list response before the cached child is reactivated", { tag: "@server-changes" }, async ({ page }) => {
  await installLinkedWorktreeGithubFixture(page);
  await page.unroute(/\/api\/github\/pulls(?:\?|$)/);
  const pendingRoutes = [];
  await page.route(/\/api\/github\/pulls(?:\?|$)/, (route) => {
    pendingRoutes.push(route);
  });
  await openLinkedWorktreePullRequests(page);
  await expect.poll(() => pendingRoutes.length).toBe(1);

  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await pendingRoutes[0].fulfill({
    json: githubPullsResponse("Stale pull request"),
  });

  await chooseLinkedWorktreeGithubList(page, "Pull Requests");
  await expect.poll(() => pendingRoutes.length).toBe(2);
  await pendingRoutes[1].fulfill({
    json: githubPullsResponse("Fresh pull request"),
  });
  const pullsPage = page.locator("caffold-github-pulls-list-page");
  await expect(pullsPage).toContainText("Fresh pull request");
  await expect(pullsPage).not.toContainText("Stale pull request");
});

test("stops an older GitHub activation before it loads content for a replaced route", { tag: "@server-changes" }, async ({
  page,
}) => {
  const fixture = await installLinkedWorktreeGithubFixture(page);
  await page.unroute(/\/api\/github\/status(?:\?|$)/);
  const pendingStatus = [];
  await page.route(/\/api\/github\/status(?:\?|$)/, (route) => {
    pendingStatus.push(route);
  });

  await page.goto(`/tasks/${THREAD_ID}/github/pulls`);
  await expect.poll(() => pendingStatus.length).toBe(1);
  await chooseLinkedWorktreeGithubList(page, "Issues");
  await expect(page).toHaveURL(`/tasks/${THREAD_ID}/github/issues`);
  await expect.poll(() => pendingStatus.length).toBe(2);

  await pendingStatus[0].fulfill({
    json: githubStatusResponse(fixture.repository, fixture.github),
  });
  await page.waitForTimeout(100);
  expect(fixture.counts.pulls).toBe(0);
  expect(fixture.counts.issues).toBe(0);

  await pendingStatus[1].fulfill({
    json: githubStatusResponse(fixture.repository, fixture.github),
  });
  await expect(page.locator("caffold-github-issues-list-page")).toContainText(
    "Keep task GitHub lists fresh",
  );
  expect(fixture.counts.pulls).toBe(0);
  expect(fixture.counts.issues).toBe(1);
});

for (const list of [
  {
    kind: "issues",
    element: "caffold-github-issues-list-page",
    route: /\/api\/github\/issues(?:\?|$)/,
    row: "button[data-issue-number]",
    phrase: "Loading issues...",
    older: "Older issue page",
    response: (page) => pagedGithubListResponse(githubIssuesResponse(`Issue on page ${page}`), page, 3),
  },
  {
    kind: "pulls",
    element: "caffold-github-pulls-list-page",
    route: /\/api\/github\/pulls(?:\?|$)/,
    row: "button[data-pull-number]",
    phrase: "Loading pull requests...",
    older: "Older pull request page",
    response: (page) => pagedGithubListResponse(githubPullsResponse(`Pull request on page ${page}`), page, 3),
  },
]) {
  test(`keeps one ${list.kind} loading phrase at the first row through opening and paging`, { tag: "@all-viewports" }, async ({
    page,
  }) => {
    await installLinkedWorktreeGithubFixture(page);
    await page.unroute(list.route);
    const pendingRoutes = [];
    await page.route(list.route, (route) => {
      pendingRoutes.push(route);
    });

    // The list draws its phrase into its shadow root, which a document observer
    // does not see, so every root is observed as it is attached.
    await page.addInitScript((selector) => {
      window.listLoadingPhrases = [];
      const observer = new MutationObserver(() => {
        const list = window.listLoadingPhraseOwner;
        for (const phrase of list?.shadowRoot?.querySelectorAll("caffold-loading-text") ?? []) {
          if (!window.listLoadingPhrases.includes(phrase)) {
            window.listLoadingPhrases.push(phrase);
          }
        }
      });
      const attachShadow = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (init) {
        const root = attachShadow.call(this, init);
        if (this.matches(selector)) window.listLoadingPhraseOwner = this;
        observer.observe(root, { childList: true, subtree: true });
        return root;
      };
    }, list.element);

    await page.goto(`/tasks/${THREAD_ID}`);
    // Fast-forwarding moves past the list's own wait without racing it.
    await page.clock.install();
    const shownPhrases = () => page.evaluate(() => window.listLoadingPhrases.length);

    await chooseLinkedWorktreeGithubList(page, list.kind === "pulls" ? "Pull Requests" : "Issues");
    await expect.poll(() => pendingRoutes.length).toBe(1);
    const listPage = page.locator(list.element);
    const phrase = listPage.locator("caffold-loading-text");
    await expect(phrase).toHaveText(list.phrase);
    await page.clock.fastForward(1_000);
    expect(await shownPhrases(), "the list's own wait keeps the phrase").toBe(1);

    await pendingRoutes[0].fulfill({ json: list.response(1) });
    const firstRow = listPage.locator(list.row).first();
    await expect(firstRow).toContainText("on page 1");
    const rowBox = await firstRow.boundingBox();

    await listPage.getByRole("button", { name: list.older }).click();
    await expect.poll(() => pendingRoutes.length).toBe(2);
    await page.clock.fastForward(1_000);
    await expect(phrase).toHaveText(list.phrase);
    await expect(listPage.locator("caffold-pagination")).toHaveAttribute("page", "2");
    const phraseBox = await phrase.boundingBox();
    const phraseMiddle = phraseBox.y + phraseBox.height / 2;
    expect(phraseMiddle).toBeGreaterThan(rowBox.y);
    expect(phraseMiddle).toBeLessThan(rowBox.y + rowBox.height);
    expect(await shownPhrases()).toBe(2);

    await listPage.getByRole("button", { name: list.older }).click();
    await expect.poll(() => pendingRoutes.length).toBe(3);
    await page.clock.fastForward(1_000);
    await expect(listPage.locator("caffold-pagination")).toHaveAttribute("page", "3");
    expect(await shownPhrases(), "a later page in the same wait keeps the phrase").toBe(2);

    await pendingRoutes[1].fulfill({ json: list.response(2) });
    await pendingRoutes[2].fulfill({ json: list.response(3) });
    await expect(firstRow).toContainText("on page 3");
    await expect(phrase).toHaveCount(0);
  });
}

test("an open issue list switches its pager tooltip, accessible name and header to the host language", { tag: "@server-changes" }, async ({ page }) => {
  await installLinkedWorktreeGithubFixture(page);
  let displayLocale = "en";
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({ json: { name: "Caffold", icon: "default", icons: [], displayLocale } })
  );
  await page.unroute(/\/api\/github\/issues(?:\?|$)/);
  await page.route(/\/api\/github\/issues(?:\?|$)/, (route) => route.fulfill({
    json: pagedGithubListResponse(githubIssuesResponse("Keep this issue title"), 1, 3),
  }));

  await page.goto(`/tasks/${THREAD_ID}/github/issues`);
  const list = page.locator("caffold-github-issues-list-page");
  const older = list.locator('button[data-page-kind="next"]');
  await expect(older).toHaveAccessibleName("Older issue page");
  await expect(older).toHaveAttribute("title", "Older issue page");
  await older.focus();

  displayLocale = "ko";
  await page.evaluate(() => {
    const gateway = window.__caffoldMockLiveEventSources.find((source) => source.readyState === 1);
    gateway.emit("display-locale-changed", {});
  });
  await expect(older).toHaveAccessibleName("더 오래된 이슈 페이지");
  await expect(older).toHaveAttribute("title", "더 오래된 이슈 페이지");
  await expect(older).toBeFocused();
  await expect(list).toContainText("Keep this issue title");
  const header = page.locator("caffold-task-github-layout .task-domain-header");
  await expect(header.getByRole("heading")).toHaveText("이슈");
  await expect(header.locator(".task-domain-subtitle")).toContainText("이슈");
});

test("Action Hints reach the issue list's page buttons in the pagination's shadow roots and leave focus where it was", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installLinkedWorktreeGithubFixture(page);
  await page.unroute(/\/api\/github\/issues(?:\?|$)/);
  await page.route(/\/api\/github\/issues(?:\?|$)/, (route) => {
    const requested = Number(new URL(route.request().url()).searchParams.get("page"));
    return route.fulfill({
      json: pagedGithubListResponse(githubIssuesResponse(`Issue on page ${requested}`), requested, 3),
    });
  });
  await page.goto(`/tasks/${THREAD_ID}`);
  await chooseLinkedWorktreeGithubList(page, "Issues");
  const listPage = page.locator("caffold-github-issues-list-page");
  const firstRow = listPage.locator("button[data-issue-number]").first();
  await expect(firstRow).toContainText("on page 1");

  const older = listPage.getByRole("button", { name: "Older issue page" });
  await waitForActionHintTarget(page, "Older issue page");
  await older.focus();
  await page.keyboard.press("f");
  const dialog = actionHintDialog(page);
  await expect(dialog.getByLabel("Older issue page")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(older).toBeFocused();

  await activateActionHint(page, "Older issue page");
  await expect(listPage.locator("caffold-pagination")).toHaveAttribute("page", "2");
  await expect(firstRow).toContainText("on page 2");
});

function githubStatusResponse(repository, github) {
  return {
    repository,
    github,
    ghAvailable: true,
    authenticated: true,
    issuesAvailable: true,
    pullsAvailable: true,
    message: null,
  };
}

function githubPullsResponse(title) {
  return {
    repository: {
      rootPath: WORKTREE_ROOT,
      branch: "query-plan-limit-offset",
      dirty: false,
    },
    github: {
      owner: "gluesql",
      name: "gluesql",
      nameWithOwner: "gluesql/gluesql",
      url: "https://github.com/gluesql/gluesql",
    },
    state: "open",
    pulls: [{
      number: 1983,
      title,
      state: "open",
      draft: false,
      author: "panarch",
      labels: [],
      comments: 0,
      updatedAt: "2026-08-03T03:00:00Z",
      url: "https://github.com/gluesql/gluesql/pull/1983",
    }],
    page: 1,
    perPage: 50,
    totalPulls: 1,
    totalPages: 1,
    hasPrevious: false,
    hasNext: false,
  };
}

function githubIssuesResponse(title) {
  return {
    repository: {
      rootPath: WORKTREE_ROOT,
      branch: "query-plan-limit-offset",
      dirty: false,
    },
    github: {
      owner: "gluesql",
      name: "gluesql",
      nameWithOwner: "gluesql/gluesql",
      url: "https://github.com/gluesql/gluesql",
    },
    state: "open",
    issues: [{
      number: 1984,
      title,
      state: "open",
      author: "panarch",
      labels: [],
      comments: 0,
      updatedAt: "2026-08-07T03:00:00Z",
      url: "https://github.com/gluesql/gluesql/issues/1984",
    }],
    page: 1,
    perPage: 50,
    totalIssues: 1,
    totalPages: 1,
    hasPrevious: false,
    hasNext: false,
  };
}

function pagedGithubListResponse(response, page, totalPages) {
  return {
    ...response,
    page,
    totalPages,
    hasPrevious: page > 1,
    hasNext: page < totalPages,
  };
}

async function emitGithubTaskEvent(page, revision) {
  await page.evaluate(({ taskId, revision }) => {
    const source = window.__taskGithubEventSources.find((candidate) =>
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
        id: `event_domain_render_${revision}`,
        taskId,
        type: "assistant_message",
        payload: { text: `Task update ${revision}` },
      },
    });
  }, { taskId: THREAD_ID, revision });
}
