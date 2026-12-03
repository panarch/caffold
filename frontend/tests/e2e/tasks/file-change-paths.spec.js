import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import {
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("starts every wrapped changed-file path at the left in an Arabic conversation", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  const fixture = await installTaskLoopFixture(page, { completedAssistantResponse: "انتهت المراجعة." });
  await fixture.seedCompletedTask();
  const longPath = `frontend/${"nested-directory/".repeat(14)}command.ts`;
  const terminal = fixture.events.at(-1);
  fixture.events = [...fixture.events, {
    id: "changed-file-rtl",
    threadId: fixture.threadId,
    type: "file_change",
    summary: "Files changed",
    payload: { paths: [longPath, "/tmp/مشروع.ts"], status: "completed" },
    position: { anchorMs: terminal.position.anchorMs + 1, index: 0 },
  }];

  await page.goto(`/tasks/${fixture.threadId}`);
  const card = page.locator(".task-file-change");
  await expect(card.locator("header")).toHaveCSS("direction", "rtl");
  const paths = card.locator("caffold-task-changed-files code");
  await expect(paths).toHaveText([longPath, "/tmp/مشروع.ts"]);
  await expect(paths.first()).toHaveCSS("direction", "ltr");
  const lines = await paths.first().evaluate((code) => {
    const range = document.createRange();
    range.selectNodeContents(code);
    return Array.from(range.getClientRects(), (line) => line.left);
  });
  expect(lines.length).toBeGreaterThan(1);
  expect(new Set(lines).size).toBe(1);
  await expect(paths.last()).toHaveCSS("direction", "ltr");
  await captureReviewScreenshot(page, testInfo, "arabic-changed-file-paths");
});

test("renders managed Task file changes relative in live cards and Work details", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page, {
    registryKey: "__fileChangePathSources",
    autoOpen: true,
  });
  await mockAgentModels(page);

  const threadId = "thread_file_change_paths";
  const turnId = "turn_file_change_paths";
  const rootPath =
    "/Users/taehoon/Library/Application Support/Caffold/data/worktrees/task-133";
  const localAbsolutePath =
    `${rootPath}/tests/./css/../css-ownership.test.mjs`;
  const task = {
    id: threadId,
    threadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Task-local file paths",
    preview: "Files changed",
    cwd: rootPath,
    cwdPath: rootPath.slice(1),
    relativeCwd: rootPath.slice(1),
    worktree: {
      rootPath: `${rootPath.slice(1)}/`,
      branch: "issue-133-relative-file-paths",
      baseRef: "origin/main",
      relativeCwd: "",
      linked: true,
    },
    createdMs: 1,
    updatedMs: 10,
    recencyMs: 10,
    lastEventSummary: "Files changed",
  };
  const event = (id, type, anchorMs, payload = {}) => ({
    id,
    threadId,
    type,
    summary: type,
    payload,
    position: { anchorMs, index: 0 },
  });
  const events = [
    event("standalone-file-change", "file_change", 1, {
      paths: [
        localAbsolutePath,
        "tests/css-ownership.test.mjs",
        `${rootPath}-copy/tests/css-ownership.test.mjs`,
        "frontend\\pages\\..\\app.js",
      ],
      status: "completed",
    }),
    event("completed-user", "user_message", 2, {
      turnId,
      text: "Finish the file path work.",
    }),
    event("completed-file-change-1", "file_change", 3, {
      turnId,
      paths: [`${rootPath}/src/./render.js`],
      status: "inProgress",
    }),
    event("completed-file-change-2", "file_change", 4, {
      turnId,
      paths: ["src/render.js", "/private/tmp/shared.js"],
      status: "completed",
    }),
    event("completed-turn", "turn_completed", 5, {
      turnId,
      status: "completed",
    }),
  ];
  const detail = {
    revision: 1,
    eventRevision: 1,
    task,
    events,
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: detail }),
  );

  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(page, detail);
  const tasksPage = page.locator("caffold-tasks-page");
  const standalone = tasksPage.locator(".task-file-change");
  await expect(standalone).toHaveCount(1);
  const standaloneFiles = standalone.locator("caffold-task-changed-files");
  await expect(standaloneFiles.locator("code")).toHaveText([
    "tests/css-ownership.test.mjs",
    `${rootPath}-copy/tests/css-ownership.test.mjs`,
    "frontend/app.js",
  ]);
  await expect(standaloneFiles.locator("li").first()).toHaveAttribute(
    "data-file-change-path",
    localAbsolutePath,
  );
  await expect(standaloneFiles.locator("code").first()).toHaveAttribute(
    "title",
    localAbsolutePath,
  );

  const workDetails = tasksPage.locator("caffold-task-work-details > details");
  await workDetails.locator(":scope > summary").click();
  const completedFiles = workDetails.locator("caffold-task-changed-files");
  const completedPaths = completedFiles.locator("code");
  await expect(completedPaths).toHaveText([
    "src/render.js",
    "/private/tmp/shared.js",
  ]);
  await expect(completedPaths.first()).toHaveAttribute(
    "title",
    `${rootPath}/src/./render.js`,
  );

  // Each list draws its rows in its own root.
  const standaloneOwner = page
    .locator(".task-file-change caffold-task-changed-files")
    .first();
  const completedOwner = page
    .locator("caffold-task-work-details caffold-task-changed-files")
    .first();
  const changedFileParts = async () => [
    await standaloneOwner.elementHandle(),
    await standaloneOwner.locator("li").first().elementHandle(),
    await completedOwner.elementHandle(),
    await completedOwner.locator("li").first().elementHandle(),
  ];
  await page.evaluate(([standaloneOwner, standaloneRow, completedOwner, completedRow]) => {
    window.__standaloneChangedFiles = standaloneOwner;
    window.__standaloneFirstFileRow = standaloneRow;
    window.__completedChangedFiles = completedOwner;
    window.__completedFirstFileRow = completedRow;
    window.__changedFileMutationCount = 0;
    for (const owner of [standaloneOwner, completedOwner]) {
      const observer = new MutationObserver((records) => {
        window.__changedFileMutationCount += records.length;
      });
      for (const root of [owner, owner.shadowRoot]) {
        observer.observe(root, {
          attributes: true,
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
    }
  }, await changedFileParts());

  const equivalentDetail = structuredClone(detail);
  equivalentDetail.revision = 2;
  equivalentDetail.eventRevision = 2;
  await emitTaskSync(page, threadId, equivalentDetail);
  await expect
    .poll(async () =>
      page.evaluate(([standaloneOwner, standaloneRow, completedOwner, completedRow]) => ({
        completedOwner: completedOwner === window.__completedChangedFiles,
        completedRow: completedRow === window.__completedFirstFileRow,
        mutations: window.__changedFileMutationCount,
        standaloneOwner: standaloneOwner === window.__standaloneChangedFiles,
        standaloneRow: standaloneRow === window.__standaloneFirstFileRow,
      }), await changedFileParts()),
    )
    .toEqual({
      completedOwner: true,
      completedRow: true,
      mutations: 0,
      standaloneOwner: true,
      standaloneRow: true,
    });

  const revisedDetail = structuredClone(detail);
  revisedDetail.revision = 3;
  revisedDetail.eventRevision = 3;
  const revisedStandalone = revisedDetail.events.find(
    ({ id }) => id === "standalone-file-change",
  );
  revisedStandalone.payload.paths.push(`${rootPath}/src/new.js`);
  revisedStandalone.payload.status = "inProgress";
  revisedStandalone.observedMs = 6;
  const revisedCompleted = revisedDetail.events.find(
    ({ id }) => id === "completed-file-change-2",
  );
  revisedCompleted.payload.paths.push(`${rootPath}/src/new-work.js`);
  revisedCompleted.observedMs = 7;
  await emitTaskSync(page, threadId, revisedDetail);

  await expect(standaloneFiles.locator("code")).toHaveText([
    "tests/css-ownership.test.mjs",
    `${rootPath}-copy/tests/css-ownership.test.mjs`,
    "frontend/app.js",
    "src/new.js",
  ]);
  await expect(completedPaths).toHaveText([
    "src/render.js",
    "/private/tmp/shared.js",
    "src/new-work.js",
  ]);
  await expect(standalone.locator(":scope > article > p")).toHaveText(
    "5 changed files · Status: inProgress",
  );
  await expect(
    standalone.locator(":scope > article > header > time"),
  ).toHaveCount(1);
  await expect(
    workDetails.locator(
      ".task-work-details-item[data-event-type='file_change'] time",
    ),
  ).toHaveCount(1);
  await expect
    .poll(async () =>
      page.evaluate(([standaloneOwner, standaloneRow, completedOwner, completedRow]) => ({
        completedOwner: completedOwner === window.__completedChangedFiles,
        completedRow: completedRow === window.__completedFirstFileRow,
        standaloneOwner: standaloneOwner === window.__standaloneChangedFiles,
        standaloneRow: standaloneRow === window.__standaloneFirstFileRow,
      }), await changedFileParts()),
    )
    .toEqual({
      completedOwner: true,
      completedRow: true,
      standaloneOwner: true,
      standaloneRow: true,
    });
  await expect(workDetails).toHaveAttribute("open", "");
  await captureReviewScreenshot(page, testInfo, "task-file-change-paths");
});

async function emitTaskSync(page, threadId, detail) {
  await page.evaluate(
    ({ detail, threadId }) => {
      const source = window.__fileChangePathSources.find(
        (candidate) =>
          candidate.url === `/api/tasks/${threadId}/stream` &&
          candidate.readyState !== 2,
      );
      if (!source) {
        throw new Error(`Task detail stream not found for ${threadId}`);
      }
      source.emit("task-sync", {
        threadId,
        revision: detail.revision,
        reason: "canonical-sync",
        detail,
      });
    },
    { detail, threadId },
  );
}
