import { expect, test } from "@playwright/test";
import {
  AGENT_CATALOG,
  AGENT_MODELS_ROUTE,
  fulfillAgentModels,
  installAgentCatalog,
} from "../support/agent-catalog-fixture.js";
import {
  installBrowserDefaults,
  mockCodexStatus,
} from "../support/browser-defaults.js";
import {
  actionHintDialog,
  activateActionHint,
  workspaceTargets,
} from "../support/action-hints.js";
import { focusLook, pointerHovers } from "../support/focus-look.js";
import {
  createdTaskFixture,
  taskDetailFixture,
} from "../support/task-api-fixture.js";
import {
  activeListTask,
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  createdTaskResponse,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";
import { formDialog } from "../support/form-dialog.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("opens each repository tool from the current Section's header", { tag: "@server-steady" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const section = {
    id: "section-tools",
    name: "src",
    repository: true,
    tasks: [activeListTask(taskDetailFixture().task)],
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: { sections: [section], unsectioned: [] } })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );
  await page.goto("/?section=section-tools");

  const header = page.locator(".detail-layout-summary");
  for (const [surface, label, tool] of [
    ["git", "Compare", "compare"],
    ["git", "Log", "log"],
    ["github", "Pull Requests", "pulls"],
    ["github", "Issues", "issues"],
  ]) {
    await header.getByRole("button", { name: "Open Git and GitHub" }).click();
    await header.getByRole("group", { name: "Git and GitHub actions" })
      .getByRole("button", { name: label, exact: true }).click();
    await expect(page).toHaveURL((url) =>
      url.searchParams.get("section") === section.id &&
      url.searchParams.get("surface") === surface &&
      url.searchParams.get("tool") === tool
    );
  }
});

test("selects a Section and opens fixed-directory Task creation", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const task = {
    id: "thread_section_entry",
    taskId: "thread_section_entry",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section entry Task",
    cwd: "frontend/tests/e2e/fixtures/home",
    cwdPath: "frontend/tests/e2e/fixtures/home",
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section entry summary",
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );

  await page.goto("/");
  const section = page.locator(
    'caffold-active-task-list .task-repository-select[data-section-id="fixture-section-1"]',
  );
  const sectionHeader = page.locator(
    'caffold-active-task-list caffold-active-task-section[data-section-id="fixture-section-1"] > .task-repository-header',
  );
  const newTask = sectionHeader.locator(".section-open");
  await expect(section).toBeVisible();
  await expect(section).toHaveJSProperty("tagName", "BUTTON");
  await expect(section).toHaveAttribute("data-active-task-section-action", "toggle-section");
  await expect(newTask).toHaveAttribute("aria-label", "New Task in home");
  // The header's own button folds; New Task sits above it and takes its press.
  await expect.poll(() => newTask.evaluate((button) => {
    const bounds = button.getBoundingClientRect();
    const x = bounds.left + bounds.width / 2;
    const y = bounds.top + bounds.height / 2;
    // The document names only the outermost host at a point.
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit?.closest("button")?.className ?? "";
  })).toBe("section-open");
  await section.click();
  await expect(page).toHaveURL("/");
  await expect(section).toHaveAttribute("aria-expanded", "false");
  await section.click();
  await expect(section).toHaveAttribute("aria-expanded", "true");

  await activateActionHint(
    page,
    /New Task in home$/,
  );

  await expect(page).toHaveURL("/?section=fixture-section-1");
  // The open Section shows on its New Task; the header stays a fold control.
  await expect(newTask).toHaveAttribute("aria-current", "page");
  await expect(section).not.toHaveAttribute("aria-current");
  const selectionPresentation = await newTask.evaluate((element) => {
    const token = (name) => {
      const probe = document.createElement("span");
      probe.style.background = `var(${name})`;
      element.parentElement.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    };
    const header = getComputedStyle(element.closest(".task-repository-header"));
    return {
      actualBackground: getComputedStyle(element).backgroundColor,
      expectedBackground: token("--control-active-bg"),
      headerBackground: header.backgroundColor,
      selectionBackground: token("--selection-bg"),
      borderLeftWidth: header.borderLeftWidth,
    };
  });
  expect(selectionPresentation.actualBackground).toBe(
    selectionPresentation.expectedBackground,
  );
  expect(selectionPresentation.headerBackground).not.toBe(
    selectionPresentation.selectionBackground,
  );
  expect(selectionPresentation.borderLeftWidth).toBe("0px");

  const detail = page.locator("caffold-detail-layout");
  const sectionTitle = detail.locator("caffold-section-detail-summary h2");
  await expect(sectionTitle).toHaveText("home");
  await expect(sectionTitle).toHaveAttribute("title", "frontend/tests/e2e/fixtures/home");
  expect(
    await sectionTitle.evaluate((element) => element.scrollWidth > element.clientWidth),
  ).toBe(false);
  await expect(detail.locator("caffold-section-detail textarea[name=prompt]")).toBeVisible();
  await expect(detail.locator("caffold-section-detail")).toContainText(
    "frontend/tests/e2e/fixtures/home",
  );
  await expect(
    detail.locator("caffold-section-detail .task-create-fixed-directory-path"),
  ).toHaveText("frontend/tests/e2e/fixtures/home");
  await expect(
    detail.locator("caffold-section-detail caffold-task-directory-field"),
  ).toHaveCount(0);
  await expect(
    detail.locator("caffold-section-github-shortcuts"),
  ).toBeHidden();

  // Outside Git a Section offers its folder's Review beside New Task, as a
  // Task outside Git does beside its conversation, and no Git menu.
  const viewSwitch = detail.locator("caffold-segmented-control[data-detail-view-switch]");
  await expect(viewSwitch).toBeVisible();
  await expect(viewSwitch.locator("button")).toHaveText(["New Task", "Review"]);
  await expect(viewSwitch.getByRole("button", { name: "New Task" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect(detail.locator("caffold-task-detail-git")).toBeHidden();
  // The terminal ends the view switch's row.
  const middles = await detail.locator(".detail-layout-summary").evaluate((header) => {
    const middle = (element) => {
      const box = element.getBoundingClientRect();
      return box.top + box.height / 2;
    };
    return [
      middle(header.querySelector("caffold-segmented-control[data-detail-view-switch]")),
      middle(header.querySelector(":scope > caffold-task-detail-terminal")),
    ];
  });
  expect(Math.abs(middles[0] - middles[1])).toBeLessThanOrEqual(1);
  await captureReviewScreenshot(page, testInfo, "section-detail-outside-git");

  const sectionScroll = detail.locator("caffold-section-detail");
  await sectionScroll.evaluate((element) => {
    element.style.height = "120px";
    element.style.maxHeight = "120px";
  });
  await expect.poll(() => sectionScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("s");
  const scrollHud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );
  await expect(scrollHud).toContainText(
    "Scroll: Section frontend/tests/e2e/fixtures/home",
  );
  await page.keyboard.press("j");
  await expect.poll(() => sectionScroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(scrollHud).toBeHidden();
});

// A Section's folder as the server lists it, in or outside Git.
async function routeSectionFolder(page, rootPath, folder) {
  const readmePath = `${rootPath}/README.md`;
  const readme = "# Fixture Home\n\nSection folder outside Git.\n";
  await page.route(/\/api\/list(?:\?|$)/, (route) => {
    const requestedPath = new URL(route.request().url()).searchParams.get("path");
    if (requestedPath !== rootPath) {
      return route.continue();
    }
    return route.fulfill({
      json: {
        root: rootPath,
        path: rootPath,
        git: folder.git,
        entries: [{
          name: "README.md",
          path: readmePath,
          kind: "file",
          isSymlink: false,
          supported: true,
          gitIgnored: false,
          size: readme.length,
          modifiedMs: null,
          git: null,
        }],
      },
    });
  });
  await page.route(/\/api\/file(?:\?|$)/, (route) => {
    const requestedPath = new URL(route.request().url()).searchParams.get("path");
    if (requestedPath !== readmePath) {
      return route.continue();
    }
    return route.fulfill({
      json: {
        path: readmePath,
        name: "README.md",
        size: readme.length,
        modifiedMs: null,
        language: "Markdown",
        content: readme,
      },
    });
  });
}

test("opens a Section's folder outside Git in Review, its files alone, and reloads there", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const task = {
    id: "thread_section_folder",
    taskId: "thread_section_folder",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section folder Task",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section folder summary",
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );
  await routeSectionFolder(page, rootPath, { git: null });

  await page.goto("/?section=fixture-section-1");
  const detail = page.locator("caffold-detail-layout");
  const viewSwitch = detail.locator("caffold-segmented-control[data-detail-view-switch]");
  await viewSwitch.getByRole("button", { name: "Review" }).click();
  await expect(page).toHaveURL("/?section=fixture-section-1&surface=review&nav=files&view=source");
  await expect(viewSwitch.getByRole("button", { name: "Review" }))
    .toHaveAttribute("aria-pressed", "true");
  const review = detail.locator("caffold-task-review");
  // No Git, so no Changes: the navigator offers the folder's files alone.
  await expect(
    review.locator('caffold-segmented-control[data-review-axis="navigator"]:visible button'),
  ).toHaveText(["Files"]);
  await review.locator('caffold-file-navigator button[data-file-tree-path$="README.md"]').click();
  await expect(page).toHaveURL(
    "/?section=fixture-section-1&surface=review&nav=files&view=source&file=README.md",
  );
  await expect(review.locator("caffold-review-file-viewer")).toContainText(
    "Section folder outside Git.",
  );

  await page.reload();
  await expect(review.locator("caffold-review-file-viewer")).toContainText(
    "Section folder outside Git.",
  );
});

test("offers GitHub work shortcuts from repository Task creation", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const repository = { rootPath, branch: "main", dirty: false };
  const github = {
    owner: "panarch",
    name: "caffold",
    nameWithOwner: "panarch/caffold",
    url: "https://github.com/panarch/caffold",
  };
  const task = {
    id: "thread_section_github_shortcuts",
    taskId: "thread_section_github_shortcuts",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section GitHub shortcuts",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: {
      rootPath: `${rootPath}/.caffold-worktrees/github-shortcuts`,
      repositoryRootPath: rootPath,
      branch: "feature/github-shortcuts",
      headSha: "0123456789abcdef0123456789abcdef01234567",
    },
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section GitHub shortcuts",
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );
  await page.route(/\/api\/github\/status(?:\?|$)/, (route) => {
    expect(new URL(route.request().url()).searchParams.get("path")).toBe(rootPath);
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
  await page.route(/\/api\/github\/issues(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        github,
        state: "open",
        issues: [],
        page: 1,
        perPage: 50,
        totalIssues: 0,
        totalPages: 0,
        hasPrevious: false,
        hasNext: false,
      },
    })
  );

  await page.goto("/?section=fixture-section-1");
  const detail = page.locator("caffold-detail-layout");
  const conversationShortcuts = detail.locator(
    "caffold-section-conversation-shortcuts",
  );
  const shortcuts = detail.locator("caffold-section-github-shortcuts");
  await expect(conversationShortcuts).toBeVisible();
  await expect(shortcuts).toBeVisible();
  await expect(shortcuts.locator(".section-github-name")).toHaveText(
    "panarch/caffold",
  );
  await expect(shortcuts.getByRole("button")).toHaveText([
    "Issues",
    "Pull Requests",
  ]);

  const composerPanel = detail.locator(
    "caffold-section-detail .task-composer-panel",
  );
  const expectedGap = await page.evaluate(() =>
    window.innerWidth <= 959 ? 10 : 14
  );
  const measureAlignment = async () => {
    const [composerBox, conversationBox, shortcutBox] = await Promise.all([
      composerPanel.boundingBox(),
      conversationShortcuts.boundingBox(),
      shortcuts.boundingBox(),
    ]);
    if (!composerBox || !conversationBox || !shortcutBox) {
      return null;
    }
    return {
      conversationLeft: Math.abs(conversationBox.x - composerBox.x),
      conversationRight: Math.abs(
        conversationBox.x + conversationBox.width - composerBox.x - composerBox.width,
      ),
      shortcutLeft: Math.abs(shortcutBox.x - conversationBox.x),
      shortcutRight: Math.abs(
        shortcutBox.x + shortcutBox.width - conversationBox.x - conversationBox.width,
      ),
      composerGap: conversationBox.y - composerBox.y - composerBox.height,
      shortcutGap: shortcutBox.y - conversationBox.y - conversationBox.height,
    };
  };
  await expect.poll(async () => {
    const alignment = await measureAlignment();
    return alignment
      ? Math.max(
        alignment.conversationLeft,
        alignment.conversationRight,
        alignment.shortcutLeft,
        alignment.shortcutRight,
      )
      : Infinity;
  }).toBeLessThanOrEqual(0.5);
  await expect.poll(async () => {
    const alignment = await measureAlignment();
    return alignment ? Math.abs(alignment.composerGap - expectedGap) : Infinity;
  }).toBeLessThanOrEqual(1);
  await expect.poll(async () => {
    const alignment = await measureAlignment();
    return alignment ? Math.abs(alignment.shortcutGap - expectedGap) : Infinity;
  }).toBeLessThanOrEqual(1);

  const [issuesBox, pullsBox] = await Promise.all([
    shortcuts.getByRole("button", { name: "Issues" }).boundingBox(),
    shortcuts.getByRole("button", { name: "Pull Requests" }).boundingBox(),
  ]);
  expect(issuesBox).not.toBeNull();
  expect(pullsBox).not.toBeNull();
  if (!issuesBox || !pullsBox) {
    throw new Error("GitHub shortcut rows did not render");
  }
  expect(pullsBox.y).toBeGreaterThanOrEqual(issuesBox.y + issuesBox.height);

  // The last row meets the card's rounded corners, so focus may not draw a
  // square ring of its own there.
  for (const name of ["Issues", "Pull Requests"]) {
    const row = shortcuts.getByRole("button", { name });
    await page.mouse.move(0, 0);
    await row.evaluate((element) => element.blur());
    const resting = await focusLook(row);
    await row.hover();
    const hovered = await focusLook(row);
    await page.mouse.move(0, 0);
    await page.keyboard.press("Shift");
    await row.evaluate((element) => element.focus());
    expect(await row.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    const focused = await focusLook(row);
    expect(focused).not.toEqual(resting);
    expect(hovered).toEqual(await pointerHovers(page) ? focused : resting);
  }

  await activateActionHint(page, /Open GitHub Issues$/);
  await expect(page).toHaveURL(
    "/?section=fixture-section-1&surface=github&tool=issues",
  );
  await expect(detail.locator("caffold-github-issues-list-page")).toBeVisible();
});

for (const provider of ["codex", "claude", "grok", "antigravity", "copilot", "muse"]) {
test(`previews a ${provider} conversation ID and forks it into the selected Section`, { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const sourceThreadId = "601d3a74-f141-4273-ac04-7d5661b2edcb";
  const childTaskId = "fb4c5cdb-762b-4142-be08-06c4475b4456";
  const sourceTask = {
    id: "section-fork-anchor",
    taskId: "section-fork-anchor",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section fork anchor",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: null,
    createdMs: 10,
    updatedMs: 20,
    lastEventSummary: "Section fork anchor",
  };
  const childTask = {
    ...sourceTask,
    id: childTaskId,
    taskId: childTaskId,
    title: "Fork of Long-running work",
    preview: "Continue the established implementation direction.",
    createdMs: 30,
    updatedMs: 30,
    lastEventSummary: "Inherited answer",
  };
  const childFork = createdTaskResponse({
    ...taskDetailFixture(),
    taskId: childTaskId,
    provider,
    task: childTask,
    events: [],
  }, {
    section: {
      id: "fixture-section-1",
      name: rootPath,
      repository: false,
    },
    beforeSectionId: null,
    beforeTaskId: sourceTask.taskId,
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([sourceTask]) })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );

  let previewRequests = 0;
  await page.route(/\/api\/task-forks\/preview$/, async (route) => {
    previewRequests += 1;
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      provider,
      sourceId: sourceThreadId,
    });
    await route.fulfill({
      json: {
        provider,
        sourceId: sourceThreadId,
        displayName: "Long-running work",
        summary: "Continue the established implementation direction.",
        status: { type: "notLoaded" },
        backgroundWork: false,
        canFork: true,
        cwd: "/Users/example/Workspace/other-project",
        lastActivityMs: Date.UTC(2026, 7, 28, 3, 20),
        recentHistory: [
          { role: "user", text: "Keep the conversation context.\nDo not copy files." },
          { role: "assistant", text: "I will preserve the conversation only." },
        ],
      },
    });
  });

  let observeFork;
  const forkObserved = new Promise((resolve) => {
    observeFork = resolve;
  });
  let releaseFork;
  const forkGate = new Promise((resolve) => {
    releaseFork = resolve;
  });
  let forkRequests = 0;
  await page.route(/\/api\/task-forks$/, async (route) => {
    forkRequests += 1;
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      provider,
      sourceId: sourceThreadId,
      sectionId: "fixture-section-1",
    });
    observeFork();
    await forkGate;
    await route.fulfill({ json: childFork });
  });

  await page.goto("/?section=fixture-section-1");
  const shortcuts = page.locator("caffold-section-conversation-shortcuts");
  await expect(shortcuts).toBeVisible();
  await expect(shortcuts.getByRole("heading")).toHaveText("Existing conversations");
  await expect(shortcuts).toContainText(
    "Create a Task here with an existing conversation's history.",
  );
  const openButton = shortcuts.getByRole("button", {
    name: "Fork conversation",
  });
  await expect(openButton).toBeEnabled();
  await expect.poll(() => workspaceTargets(page, "section:fixture-section-1:"))
    .toContainEqual(["fork-conversation", "Fork conversation"]);

  await page.mouse.move(0, 0);
  await openButton.evaluate((element) => element.blur());
  const resting = await focusLook(openButton);
  await openButton.hover();
  const hovered = await focusLook(openButton);
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift");
  await openButton.evaluate((element) => element.focus());
  expect(await openButton.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  const focused = await focusLook(openButton);
  expect(focused).not.toEqual(resting);
  expect(hovered).toEqual(await pointerHovers(page) ? focused : resting);

  await openButton.click();
  const dialog = formDialog(page, { name: "Fork a conversation" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".conversation-fork-target dd")).toHaveText(rootPath);
  let threadIdInput = dialog.locator("#conversation-fork-thread-id");
  await expect(threadIdInput).toHaveAttribute("dir", "ltr");
  // The Agent field draws as the form's other fields do: as tall as the ID
  // field, with its chevron over its end.
  expect(await dialog.getByLabel("Agent").evaluate((select) => {
    const input = select.getRootNode().querySelector("#conversation-fork-thread-id");
    const box = select.getBoundingClientRect();
    const chevron = select.parentElement.shadowRoot.querySelector(".select-chevron").getBoundingClientRect();
    return {
      appearance: getComputedStyle(select).appearance,
      sameHeight: Math.abs(box.height - input.getBoundingClientRect().height) <= 0.5,
      chevronAtEnd: chevron.left > box.left + box.width / 2 && chevron.right < box.right,
      chevronCentered: Math.abs(box.top + box.height / 2 - (chevron.top + chevron.height / 2)) <= 1,
    };
  })).toEqual({ appearance: "none", sameHeight: true, chevronAtEnd: true, chevronCentered: true });

  await dialog.getByLabel("Agent").selectOption(provider);
  const selectedAgent = await dialog.getByLabel("Agent").locator("option:checked").innerText();
  await threadIdInput.focus();
  await expect(threadIdInput).toBeFocused();
  await page.keyboard.press("f");
  await expect(threadIdInput).toHaveValue("f");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(threadIdInput).toHaveValue("f");
  await expect(dialog.getByRole("button", {
    name: "Cancel",
    exact: true,
  })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(openButton).toBeFocused();

  await openButton.click();
  await expect(dialog).toBeVisible();
  threadIdInput = dialog.locator("#conversation-fork-thread-id");
  await expect(threadIdInput).toBeFocused();
  await threadIdInput.evaluate((input) => {
    input.dispatchEvent(new CompositionEvent("compositionstart", {
      bubbles: true,
      composed: true,
      data: "ㅎ",
    }));
    input.dispatchEvent(new KeyboardEvent("keydown", {
      bubbles: true,
      composed: true,
      cancelable: true,
      code: "Escape",
      isComposing: true,
      key: "Escape",
    }));
  });
  await expect(threadIdInput).toBeFocused();
  await expect(dialog).toBeVisible();
  await threadIdInput.evaluate((input) => {
    input.dispatchEvent(new CompositionEvent("compositionend", {
      bubbles: true,
      composed: true,
      data: "ㅎ",
    }));
  });
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("button", {
    name: "Cancel",
    exact: true,
  })).toBeFocused();

  await page.keyboard.press("f");
  const initialHint = actionHintDialog(page);
  await expect(initialHint).toBeVisible();
  await expect(
    initialHint.getByRole("button", { name: / — Focus (Thread|Session) ID$/ }),
  ).toBeVisible();
  await expect(
    initialHint.getByRole("button", { name: / — Cancel$/ }),
  ).toBeVisible();
  await expect(
    initialHint.getByRole("button", { name: / — Preview conversation$/ }),
  ).toHaveCount(0);
  const inputCode = await initialHint.getByRole("button", {
    name: / — Focus (Thread|Session) ID$/,
  }).getAttribute("data-action-hint-code");
  expect(inputCode).toBeTruthy();
  await page.keyboard.type(inputCode.toLowerCase());
  await expect(initialHint).toBeHidden();
  await expect(threadIdInput).toBeFocused();

  await threadIdInput.fill(provider === "codex" ? `codex://threads/${sourceThreadId}` : sourceThreadId);
  expect(previewRequests).toBe(0);
  await expect(dialog.getByRole("button", {
    name: "Fork task",
    exact: true,
  })).toBeDisabled();
  await threadIdInput.press("Enter");

  await expect(dialog.locator("[data-fork-preview='name']")).toHaveText(
    "Long-running work",
  );
  await expect(dialog.locator("[data-fork-preview='provider']")).toHaveText(selectedAgent);
  await expect(dialog.locator("[data-fork-preview='status']")).toHaveText(
    "Live status unavailable",
  );
  await expect(dialog.locator(".conversation-fork-unavailable-reason")).toBeHidden();
  await expect(dialog.locator("[data-fork-preview='cwd']")).toHaveText(
    "/Users/example/Workspace/other-project",
  );
  await expect(dialog.locator(".conversation-fork-summary")).toContainText(
    "Continue the established implementation direction.",
  );
  await expect(dialog.locator(".conversation-fork-history-list article")).toHaveCount(2);
  await expect(dialog.locator(".conversation-fork-history-list")).toContainText(
    "Keep the conversation context.\nDo not copy files.",
  );
  expect(previewRequests).toBe(1);

  const forkButton = dialog.locator("[data-fork-dialog-action='fork']");
  await expect(forkButton).toBeEnabled();
  const forkBody = dialog.locator(".form-dialog-body");
  // The body reaches just past the ID field: the field shows at the top, and
  // what lies below it, on a phone the Preview button too, scrolls.
  await forkBody.evaluate((element) => {
    const field = element
      .getRootNode()
      .host.getRootNode()
      .querySelector("#conversation-fork-thread-id");
    const height = field.getBoundingClientRect().bottom - element.getBoundingClientRect().top + 4;
    element.style.height = `${height}px`;
    element.style.maxHeight = `${height}px`;
  });
  await expect.poll(() => forkBody.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await forkButton.focus();
  await page.keyboard.press("s");
  const forkHud = dialog.locator(
    "caffold-keyboard-navigation-presentation caffold-scroll-mode-hud .scroll-mode-status",
  );
  await expect(forkHud).toContainText("Scroll: Fork a conversation");
  await page.keyboard.press("j");
  await expect.poll(() => forkBody.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(forkHud).toBeHidden();
  await expect(dialog).toBeVisible();
  await forkBody.evaluate((element) => {
    if (element.scrollTop === 0) {
      return;
    }
    return new Promise((resolve) => {
      element.addEventListener("scroll", () => resolve(), { once: true });
      element.scrollTop = 0;
    });
  });

  await page.keyboard.press("f");
  const topHint = actionHintDialog(page);
  await expect(topHint).toBeVisible();
  for (const name of [
    / — Focus (Thread|Session) ID$/,
    / — Cancel$/,
    / — Fork task$/,
  ]) {
    await expect(topHint.getByRole("button", { name })).toBeVisible();
  }
  await expect(topHint.getByRole("button", {
    name: / — Preview conversation$/,
  })).toHaveCount(testInfo.project.name === "phone" ? 0 : 1);
  await page.keyboard.press("Escape");

  const previewButton = dialog.getByRole("button", {
    name: "Preview conversation",
    exact: true,
  });
  await previewButton.evaluate((button) => {
    let slotted = button;
    while (slotted && !slotted.assignedSlot) slotted = slotted.parentElement;
    const scrollport = slotted?.assignedSlot?.closest(".form-dialog-body");
    if (!scrollport) {
      throw new Error("Fork preview button lost its owning scrollport");
    }
    const before = scrollport.scrollTop;
    let settle;
    let onScroll;
    const settled = new Promise((resolve) => {
      settle = resolve;
      onScroll = () => resolve();
      scrollport.addEventListener("scroll", onScroll, { once: true });
    });
    button.scrollIntoView({ block: "nearest" });
    if (scrollport.scrollTop === before) {
      scrollport.removeEventListener("scroll", onScroll);
      settle();
    }
    return settled;
  });
  await page.keyboard.press("f");
  const readyHint = actionHintDialog(page);
  await expect(readyHint).toBeVisible();
  for (const name of [
    / — Preview conversation$/,
    / — Cancel$/,
    / — Fork task$/,
  ]) {
    await expect(readyHint.getByRole("button", { name })).toBeVisible();
  }
  await captureReviewScreenshot(
    page,
    testInfo,
    "conversation-fork-dialog-action-hints",
  );

  const forkCode = await readyHint.getByRole("button", {
    name: / — Fork task$/,
  }).getAttribute("data-action-hint-code");
  expect(forkCode).toBeTruthy();
  await page.keyboard.type(forkCode.toLowerCase());
  await expect(readyHint).toBeHidden();
  await forkObserved;
  await expect(forkButton).toHaveText("Forking…");
  await expect(forkButton).toBeDisabled();
  await expect(dialog.getByRole("button", {
    name: "Cancel",
    exact: true,
  })).toBeDisabled();
  await expect(threadIdInput).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  releaseFork();

  await expect(page).toHaveURL(new RegExp(`/tasks/${childTaskId}$`));
  await expect(page.locator("caffold-task-detail-summary .task-detail-heading > h2")).toHaveText(
    "Fork of Long-running work",
  );
  await expect(page.locator("caffold-task-navigator .task-row-title")).toHaveText([
    "Fork of Long-running work",
    "Section fork anchor",
  ]);
  expect(forkRequests).toBe(1);
});

}

test("an idle Muse preview with a background tool stays read-only", { tag: "@server-steady" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const task = {
    taskId: "section-background",
    ...canonicalTaskState("idle"),
    title: "Ongoing work",
    cwd: "project",
    cwdPath: "project",
    worktree: null,
    createdMs: 10,
    updatedMs: 20,
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  const sourceId = "5cdbd21c-c80a-4e90-bb72-d0f3d3e90758";
  await page.route("**/api/task-forks/preview", (route) =>
    route.fulfill({ json: {
      provider: "muse", sourceId, displayName: "A long command",
      status: { type: "idle" }, backgroundWork: true, canFork: false,
      cwd: "/workspace", recentHistory: [],
    } }),
  );

  await page.goto("/?section=fixture-section-1");
  await page.getByRole("button", { name: "Fork conversation" }).click();
  const dialog = formDialog(page, { name: "Fork a conversation" });
  await dialog.getByLabel("Agent").selectOption("muse");
  await dialog.locator("#conversation-fork-thread-id").fill(sourceId);
  await dialog.getByRole("button", { name: "Preview conversation" }).click();
  await expect(dialog.locator("[data-fork-preview='status']")).toHaveText("background work");
  await expect(dialog.getByRole("button", { name: "Fork task" })).toBeDisabled();
});

test("keeps non-idle and unknown previews read-only and cancels an in-flight preview", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const task = {
    id: "section-active-preview",
    taskId: "section-active-preview",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section active preview",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: null,
    createdMs: 10,
    updatedMs: 20,
    lastEventSummary: "Section active preview",
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) })
  );

  let observeSlowPreview;
  const slowPreviewObserved = new Promise((resolve) => {
    observeSlowPreview = resolve;
  });
  let releaseSlowPreview;
  const slowPreviewGate = new Promise((resolve) => {
    releaseSlowPreview = resolve;
  });
  let finishSlowPreview;
  const slowPreviewFinished = new Promise((resolve) => {
    finishSlowPreview = resolve;
  });
  let previewRequests = 0;
  await page.route(/\/api\/task-forks\/preview$/, async (route) => {
    previewRequests += 1;
    const { sourceId } = route.request().postDataJSON();
    if (sourceId === "missing-thread") {
      return route.fulfill({
        status: 404,
        json: {
          error: {
            code: "task_fork_source_unresolved",
            message: "Codex could not resolve that Thread ID",
          },
        },
      });
    }
    if (sourceId === "slow-thread") {
      observeSlowPreview();
      await slowPreviewGate;
      try {
        return await route.fulfill({
          json: {
            provider: "codex",
            sourceId,
            displayName: "Slow external work",
            summary: null,
            status: { type: "idle" },
            backgroundWork: false,
            canFork: true,
            cwd: "/workspace/slow",
            lastActivityMs: null,
            recentHistory: [],
          },
        });
      } finally {
        finishSlowPreview();
      }
    }
    return route.fulfill({
      json: {
        provider: "codex",
        sourceId,
        displayName: sourceId === "unknown-thread"
          ? "Unknown external work"
          : "Active external work",
        summary: null,
        status: sourceId === "unknown-thread"
          ? { type: "unknown" }
          : { type: "active", activeFlags: [] },
        backgroundWork: false,
        canFork: false,
        cwd: "/workspace/active",
        lastActivityMs: null,
        recentHistory: [],
      },
    });
  });

  await page.goto("/?section=fixture-section-1");
  const openButton = page.getByRole("button", {
    name: "Fork conversation",
  });
  await openButton.click();
  const dialog = formDialog(page, { name: "Fork a conversation" });
  const input = dialog.getByLabel("Thread ID");
  await input.fill("active-external-thread");
  expect(previewRequests).toBe(0);
  await dialog.getByRole("button", { name: "Preview conversation" }).click();
  await expect(dialog.locator("[data-fork-preview='status']")).toHaveText("Active");
  await expect(dialog).toContainText(
    "Forking is unavailable while the conversation is active.",
  );
  await expect(dialog.getByRole("button", { name: "Fork task" })).toBeDisabled();

  await input.fill("missing-thread");
  await expect(dialog.locator(".conversation-fork-preview")).toBeHidden();
  await dialog.getByRole("button", { name: "Preview conversation" }).click();
  await expect(dialog).toContainText("Codex could not resolve that Thread ID");
  await expect(dialog).toBeVisible();
  await input.fill("another-thread");
  await expect(dialog).not.toContainText("Codex could not resolve that Thread ID");

  await input.fill("unknown-thread");
  await dialog.getByRole("button", { name: "Preview conversation" }).click();
  await expect(dialog.locator("[data-fork-preview='status']")).toHaveText("Unknown");
  await expect(dialog).toContainText(
    "The agent reported a conversation status that Caffold cannot fork.",
  );
  await expect(dialog.getByRole("button", { name: "Fork task" })).toBeDisabled();

  await input.fill("slow-thread");
  await dialog.getByRole("button", { name: "Preview conversation" }).click();
  await slowPreviewObserved;
  await expect(dialog).toContainText("Loading the conversation…");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(openButton).toBeFocused();
  expect(previewRequests).toBe(4);
  releaseSlowPreview();
  await slowPreviewFinished;
});

test("the fork chooser remains available when Codex is missing", { tag: "@server-steady" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const task = { ...taskDetailFixture().task, taskId: "fork-anchor", id:"fork-anchor", cwdPath:"", relativeCwd:"" };
  await page.route(/\/api\/tasks(?:\?|$)/, route => route.fulfill({json:activeTaskProjection([task])}));
  await page.route(/\/api\/codex\/readiness(?:\?|$)/, route => route.fulfill({json:{readiness:{...mockCodexStatus().readiness,state:"missing",blocksTaskOperations:true}}}));

  await page.goto("/?section=fixture-section-1");
  const shortcuts = page.locator("caffold-section-conversation-shortcuts");
  await expect(shortcuts).toBeVisible();
  await shortcuts.getByRole("button", {name:"Fork conversation"}).click();
  const chooser = formDialog(page, {name:"Fork a conversation"});
  await expect(chooser.getByLabel("Agent").locator("option")).toHaveText([
    "Codex",
    "Claude",
    "Grok",
    "Antigravity",
    "GitHub Copilot",
    "Muse Code",
  ]);
  await chooser.getByLabel("Agent").selectOption("claude");
  await expect(chooser.getByLabel("Session ID")).toBeEnabled();
});

test("returns a missing Section route to Tasks home", { tag: "@server-steady" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: { sections: [], unsectioned: [] } })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );

  await page.goto("/?section=missing-section");
  await expect(page).toHaveURL("/");
});

test("keeps a repository Section draft while switching shared surfaces", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const markdownPath = `${rootPath}/README.md`;
  const markdownContent = "# Fixture Home\n\nSection Markdown Preview.\n";
  const task = {
    id: "thread_repository_section",
    taskId: "thread_repository_section",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Repository Section Task",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: {
      rootPath: "frontend/tests/e2e/fixtures/home/.caffold-worktrees/repository-section",
      repositoryRootPath: rootPath,
      branch: "feature/section-detail",
      headSha: "0123456789abcdef0123456789abcdef01234567",
    },
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Repository Section summary",
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );
  await page.route(/\/api\/list(?:\?|$)/, (route) => {
    const requestedPath = new URL(route.request().url()).searchParams.get("path");
    if (requestedPath !== rootPath) {
      return route.continue();
    }
    return route.fulfill({
      json: {
        root: rootPath,
        path: rootPath,
        git: { rootPath, branch: "main", dirty: false },
        entries: [{
          name: "README.md",
          path: markdownPath,
          kind: "file",
          isSymlink: false,
          supported: true,
          gitIgnored: false,
          size: markdownContent.length,
          modifiedMs: null,
          git: null,
        }],
      },
    });
  });
  await page.route(/\/api\/file(?:\?|$)/, (route) => {
    const requestedPath = new URL(route.request().url()).searchParams.get("path");
    if (requestedPath !== markdownPath) {
      return route.continue();
    }
    return route.fulfill({
      json: {
        path: markdownPath,
        name: "README.md",
        size: markdownContent.length,
        modifiedMs: null,
        language: "Markdown",
        content: markdownContent,
      },
    });
  });
  await page.route(/\/api\/git\/status(?:\?|$)/, (route) => {
    const requestedPath = new URL(route.request().url()).searchParams.get("path");
    if (requestedPath !== rootPath) {
      return route.continue();
    }
    return route.fulfill({
      json: {
        repository: { rootPath, branch: "main", dirty: false },
        files: [],
        additions: 0,
        deletions: 0,
      },
    });
  });

  await page.goto("/");
  await page.locator(
    'caffold-active-task-list .section-open[data-section-id="fixture-section-1"]',
  ).click();

  const detail = page.locator("caffold-detail-layout");
  const switcher = detail.locator(
    "caffold-segmented-control[data-detail-view-switch]",
  );
  await expect(switcher).toBeVisible();
  await expect(switcher.locator("button")).toHaveText([
    "New Task",
    "Working Tree",
    "Branch",
  ]);
  // What the Lucide stub draws for Plus, FileDiff, and GitCompare.
  for (const [value, icon] of [
    ["new", 'svg path[d="M12 5v14"]'],
    ["working", 'svg path[d="M9 10h6"]'],
    ["branch", 'svg circle[cx="18"]'],
  ]) {
    await expect(
      switcher.locator(`button[data-segmented-value="${value}"]`).locator(icon),
    ).toHaveCount(1);
  }
  await expect(detail.locator("caffold-task-detail-git")).toBeVisible();

  if (await page.evaluate(() => window.innerWidth > 520)) {
    // The terminal button closes the Section header's controls; each control
    // draws its button in its own root.
    const rightAlignment = await detail.locator(
      ".detail-layout-actions button, caffold-task-detail-terminal button",
    ).evaluateAll((buttons, header) => {
      const visibleActionButtons = buttons
        .filter((button) => button.getBoundingClientRect().width > 0);
      const rightmostButton = visibleActionButtons.reduce((rightmost, button) =>
        button.getBoundingClientRect().right > rightmost.getBoundingClientRect().right
          ? button
          : rightmost
      );
      const headerBox = header.getBoundingClientRect();
      const buttonBox = rightmostButton.getBoundingClientRect();
      return {
        headerPaddingRight: Number.parseFloat(
          getComputedStyle(header).paddingRight,
        ),
        rightInset: headerBox.right - buttonBox.right,
      };
    }, await detail.locator(".detail-layout-summary").elementHandle());
    expect(
      Math.abs(rightAlignment.rightInset - rightAlignment.headerPaddingRight),
    ).toBeLessThanOrEqual(0.5);
  }

  const prompt = detail.locator("caffold-section-detail textarea[name=prompt]");
  await prompt.evaluate((textarea) => {
    textarea.value = "Preserve this Section draft";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await activateActionHint(page, /Open Working Tree$/);
  await expect(page).toHaveURL(
    "/?section=fixture-section-1&surface=review",
  );
  await expect(detail.locator(".detail-review-slot")).toBeVisible();

  const review = detail.locator("caffold-task-review");
  await review.getByRole("button", { name: "Files", exact: true }).click();
  await review
    .locator(`caffold-file-navigator button[data-file-tree-path="${markdownPath}"]`)
    .click();
  await review.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page).toHaveURL(
    "/?section=fixture-section-1&surface=review&nav=files&view=preview&file=README.md",
  );
  await expect(review.locator(".markdown-preview-body h1")).toHaveText("Fixture Home");

  // A phone's open file leads the screen; its Back returns to the files and
  // the Section header with them.
  const phone = testInfo.project.name === "phone";
  if (phone) {
    await review.getByRole("button", { name: "Back to navigator" }).click();
  }
  await switcher.locator('button[data-segmented-value="new"]').click();
  await expect(page).toHaveURL("/?section=fixture-section-1");
  await expect(prompt).toHaveValue("Preserve this Section draft");

  await switcher.locator('button[data-segmented-value="working"]').click();
  if (phone) {
    await expect(page).toHaveURL(
      "/?section=fixture-section-1&surface=review&nav=files&view=preview",
    );
    return;
  }
  await expect(page).toHaveURL(
    "/?section=fixture-section-1&surface=review&nav=files&view=preview&file=README.md",
  );
  await expect(review.locator(".markdown-preview-body h1")).toHaveText("Fixture Home");
});

test("offers one compact Back to Tasks from every Section surface root", { tag: "@phone" }, async ({ page }, testInfo) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const repository = { rootPath, branch: "main", dirty: false };
  const github = {
    owner: "example",
    name: "caffold",
    nameWithOwner: "example/caffold",
    url: "https://github.com/example/caffold",
  };
  const task = {
    id: "thread_section_back",
    taskId: "thread_section_back",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section Back Task",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: {
      rootPath: `${rootPath}/.caffold-worktrees/section-back`,
      repositoryRootPath: rootPath,
      branch: "feature/section-back",
      headSha: "0123456789abcdef0123456789abcdef01234567",
    },
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section Back summary",
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );
  await page.route(/\/api\/git\/status(?:\?|$)/, (route) =>
    route.fulfill({
      json: { repository, files: [], additions: 0, deletions: 0 },
    })
  );
  await page.route(/\/api\/git\/log(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        commits: [],
        page: 1,
        perPage: 50,
        totalCommits: 0,
        totalPages: 1,
        hasPrevious: false,
        hasNext: false,
      },
    })
  );
  await page.route(/\/api\/github\/status(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        github,
        ghAvailable: true,
        authenticated: true,
        issuesAvailable: true,
        pullsAvailable: true,
        message: null,
      },
    })
  );
  await page.route(/\/api\/github\/issues(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        github,
        state: "open",
        issues: [],
        page: 1,
        perPage: 50,
        totalIssues: 0,
        totalPages: 1,
        hasPrevious: false,
        hasNext: false,
      },
    })
  );

  const workspace = page.locator("caffold-task-workspace");
  const tasksPage = page.locator("caffold-tasks-page");
  const back = workspace.locator(".task-workspace-back");
  const title = page.locator("caffold-section-detail-summary h2");
  const surfaces = [
    ["/?section=fixture-section-1", "new"],
    ["/?section=fixture-section-1&surface=review", "review"],
    ["/?section=fixture-section-1&surface=git&tool=log", "git"],
    ["/?section=fixture-section-1&surface=github&tool=issues", "github"],
  ];

  for (const [url, detailView] of surfaces) {
    await page.goto(url);
    await expect(page).toHaveURL(url);
    await expect(tasksPage).toHaveAttribute("data-tasks-view", "detail");
    await expect(tasksPage).toHaveAttribute("data-task-detail-view", detailView);
    await expect(back, url).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Back( |$)/ }),
      url,
    ).toHaveCount(1);
    await expect(title).toHaveText("home");
    const backBox = await back.boundingBox();
    const titleBox = await title.boundingBox();
    expect(titleBox.x, url).toBeGreaterThanOrEqual(backBox.x + backBox.width);
    expect(
      Math.abs(
        backBox.y + backBox.height / 2 - (titleBox.y + titleBox.height / 2),
      ),
      url,
    ).toBeLessThanOrEqual(2);
    await captureReviewScreenshot(page, testInfo, `section-${detailView}-compact-back`);

    const historyLength = await page.evaluate(() => window.history.length);
    await back.click();
    await expect(page).toHaveURL("/");
    await expect(tasksPage).toHaveAttribute("data-tasks-view", "home");
    await expect(workspace).not.toHaveAttribute(
      "data-workspace-route-control-visible",
      "",
    );
    await expect
      .poll(() => page.evaluate(() => window.history.length))
      .toBe(historyLength);
  }
});

test("stands a phone Section's folder, Composer, and cards on the edge line", { tag: "@phone" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const task = {
    id: "thread_section_edge",
    taskId: "thread_section_edge",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section edge Task",
    cwd: "frontend/tests/e2e/fixtures/home",
    cwdPath: "frontend/tests/e2e/fixtures/home",
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section edge summary",
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );
  await page.goto("/?section=fixture-section-1");
  const detail = page.locator("caffold-detail-layout");
  await expect(detail.locator("caffold-section-detail textarea[name=prompt]")).toBeVisible();

  // The edge line, where the workspace's Back draws its icon.
  const line = await page
    .locator(".task-workspace-back svg")
    .evaluate((icon) => icon.getBoundingClientRect().left);
  const width = page.viewportSize().width;
  for (const selector of [
    ".task-create-directory",
    ".task-composer-panel",
    "caffold-section-conversation-shortcuts",
  ]) {
    const box = await detail.locator(`caffold-section-detail ${selector}`).first().boundingBox();
    expect(Math.abs(box.x - line), selector).toBeLessThanOrEqual(0.5);
    expect(Math.abs(width - (box.x + box.width) - line), selector).toBeLessThanOrEqual(0.5);
  }
});

test("starts the Section composer where global New Task starts its composer", { tag: "@all-viewports" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const task = {
    id: "thread_section_offset",
    taskId: "thread_section_offset",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section offset Task",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section offset summary",
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );

  // The Section scrolls as a whole and draws Task creation in its own root.
  const composerOffset = (scroller) => page.locator(scroller).evaluate((scroll) => {
    const create = [...(scroll.shadowRoot ?? scroll).children].find(
      (child) => child.localName === "caffold-task-create",
    );
    return create.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  });

  await page.goto("/tasks/new");
  await expect(page.locator("caffold-task-new .task-new-form")).toBeVisible();
  const globalOffset = await composerOffset(
    "caffold-task-new:not([hidden]) > .task-new-workspace",
  );

  await page.goto("/?section=fixture-section-1");
  await expect(page.locator("caffold-section-detail .task-new-form")).toBeVisible();
  const sectionOffset = await composerOffset("caffold-section-detail:not([hidden])");

  expect(Math.abs(sectionOffset - globalOffset)).toBeLessThanOrEqual(0.5);
});

test("replaces the New Task context when a selected Section path changes", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const sectionId = "section-path-rebind";
  const task = {
    id: "thread_section_path_rebind",
    taskId: "thread_section_path_rebind",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section path rebind",
    cwd: "frontend/tests/e2e/fixtures/home",
    cwdPath: "frontend/tests/e2e/fixtures/home",
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section path rebind",
  };
  let projection = {
    sections: [{
      id: sectionId,
      name: "frontend/tests/e2e/fixtures/home",
      repository: true,
      tasks: [activeListTask(task)],
    }],
    unsectioned: [],
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: projection })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );
  let staleStatusRoute = null;
  await page.route(/\/api\/github\/status(?:\?|$)/, (route) => {
    const path = new URL(route.request().url()).searchParams.get("path");
    if (path === "frontend/tests/e2e/fixtures/home") {
      staleStatusRoute = route;
      return;
    }
    expect(path).toBe("frontend/tests/e2e/fixtures/other");
    return route.fulfill({
      json: {
        repository: { rootPath: path, branch: "main", dirty: false },
        github: {
          owner: "fixture",
          name: "other",
          nameWithOwner: "fixture/other",
          url: "https://github.com/fixture/other",
        },
        ghAvailable: true,
        authenticated: true,
        issuesAvailable: true,
        pullsAvailable: true,
        message: null,
      },
    });
  });

  await page.goto(`/?section=${sectionId}`);
  const sectionDetail = page.locator("caffold-section-detail");
  const shortcuts = sectionDetail.locator(
    "caffold-section-github-shortcuts",
  );
  const prompt = sectionDetail.locator("textarea[name=prompt]");
  await expect(sectionDetail).toContainText("frontend/tests/e2e/fixtures/home");
  await expect.poll(() => Boolean(staleStatusRoute)).toBe(true);
  await expect(shortcuts).toBeHidden();
  await prompt.fill("Discard this stale Section draft");

  projection = {
    sections: [{
      id: sectionId,
      name: "frontend/tests/e2e/fixtures/other",
      repository: true,
      tasks: [activeListTask(task)],
    }],
    unsectioned: [],
  };
  await page.locator("caffold-active-task-list").evaluate((list) => {
    void list.loadTasks({ force: true });
  });

  await expect(page).toHaveURL(`/?section=${sectionId}`);
  await expect(sectionDetail).toContainText("frontend/tests/e2e/fixtures/other");
  await expect(sectionDetail.locator("textarea[name=prompt]")).toHaveValue("");
  await expect.poll(() =>
    sectionDetail.locator("caffold-task-create").evaluate((taskCreate) => taskCreate.cwd)
  ).toBe("frontend/tests/e2e/fixtures/other");
  await expect(shortcuts.locator(".section-github-name")).toHaveText(
    "fixture/other",
  );

  await staleStatusRoute.fulfill({
    json: {
      repository: {
        rootPath: "frontend/tests/e2e/fixtures/home",
        branch: "main",
        dirty: false,
      },
      github: {
        owner: "fixture",
        name: "home",
        nameWithOwner: "fixture/home",
        url: "https://github.com/fixture/home",
      },
      ghAvailable: true,
      authenticated: true,
      issuesAvailable: true,
      pullsAvailable: true,
      message: null,
    },
  });
  await expect(shortcuts.locator(".section-github-name")).toHaveText(
    "fixture/other",
  );
});

test("uses the Section's last composer settings for its next Task request", { tag: "@server-steady" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const sectionId = "section-composer-seed";
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const task = {
    id: "thread_section_composer_seed",
    taskId: "thread_section_composer_seed",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section composer seed",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section composer seed",
  };
  const projection = {
    sections: [{
      id: sectionId,
      name: rootPath,
      repository: false,
      composerSettings: {
        provider: "codex",
        model: "gpt-5.6-sol",
        effort: "xhigh",
        speed: "ultrafast",
      },
      tasks: [activeListTask(task)],
    }],
    unsectioned: [],
  };
  let createdBody = null;
  let promptBody = null;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    if (route.request().method() === "POST") {
      createdBody = route.request().postDataJSON();
      return route.fulfill({
        json: createdTaskFixture({
          model: "gpt-5.6-sol",
          reasoningEffort: "xhigh",
          speed: "ultrafast",
        }),
      });
    }
    return route.fulfill({ json: projection });
  });
  await page.route("**/api/tasks/*/prompts", (route) => {
    promptBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-section-composer-seed",
        userMessageId: "message-section-composer-seed",
        steered: false,
      },
    });
  });
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );

  await page.goto(`/?section=${sectionId}`);
  const form = page.locator('caffold-section-detail .task-new-form[data-task-form="create"]');
  await expect(form.locator('input[name="model"]')).toHaveValue("gpt-5.6-sol");
  await expect(form.locator('input[name="effort"]')).toHaveValue("xhigh");
  await expect(form.locator('input[name="speed"]')).toHaveValue("ultrafast");

  await form.getByRole("textbox", { name: "New task prompt" }).fill("Use the Section settings");
  await expect(form.locator(".task-primary-action-button")).toBeEnabled();
  await form.getByRole("textbox", { name: "New task prompt" }).press("Enter");

  await expect.poll(() => createdBody).not.toBeNull();
  expect(createdBody).toMatchObject({
    cwd: rootPath,
    titleSource: "Use the Section settings",
    model: "gpt-5.6-sol",
    effort: "xhigh",
    speed: "ultrafast",
  });
  await expect.poll(() => promptBody).not.toBeNull();
  expect(promptBody).toMatchObject({
    prompt: "Use the Section settings",
    model: "gpt-5.6-sol",
    effort: "xhigh",
    speed: "ultrafast",
    activeTurnId: null,
  });
});

test("waits for the agent of the Section's remembered model instead of showing another agent's default", { tag: "@server-changes" }, async ({ page }) => {
  await installEventSourceMock(page);
  await installAgentCatalog(page);
  const sectionId = "section-remembered-agent";
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const catalog = {
    models: [
      ...AGENT_CATALOG.models,
      {
        provider: "copilot",
        model: "mai-code-2-flash",
        displayName: "MAI Code 2 Flash",
        isDefault: true,
        defaultEffort: null,
        efforts: [],
        speeds: [],
      },
    ],
    unavailable: [],
  };
  const copilot = Promise.withResolvers();
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, async (route) => {
    if (new URL(route.request().url()).searchParams.get("provider") === "copilot") {
      await copilot.promise;
    }
    return fulfillAgentModels(route, { json: catalog });
  });

  const task = {
    id: "thread_section_remembered_agent",
    taskId: "thread_section_remembered_agent",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section remembered agent",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section remembered agent",
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        sections: [{
          id: sectionId,
          name: rootPath,
          repository: false,
          composerSettings: { provider: "copilot", model: "mai-code-2-flash" },
          tasks: [activeListTask(task)],
        }],
        unsectioned: [],
      },
    })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );

  await page.goto(`/?section=${sectionId}`);
  const form = page.locator('caffold-section-detail .task-new-form[data-task-form="create"]');
  const modelButton = form.getByRole("button", { name: /Choose model/ });
  const menu = form.locator(".task-model-popover");
  await modelButton.click();
  // The menu opens on the agent the model on show waits for.
  await expect(menu.locator('.task-provider-option[data-provider="copilot"]')).toHaveAttribute("aria-pressed", "true");
  await expect(menu.locator(".task-provider-models")).toContainText("Loading models...");
  await menu.getByRole("button", { name: "Codex", exact: true }).click();
  await expect(menu.locator('[data-model="gpt-6-astra"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modelButton).toHaveAttribute("aria-busy", "true");
  await expect(form.locator('input[name="model"]')).toHaveValue("");

  copilot.resolve();
  await expect(form.locator('input[name="model"]')).toHaveValue("mai-code-2-flash");
  await expect(modelButton).not.toHaveAttribute("aria-busy");
});

test("keeps the first prompt when the created Task opens before creation answers", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    registryKey: "__sectionCreateHandoffSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const sectionId = "section-create-handoff";
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const createdTaskId = "thread_section_create_handoff";
  const seedTask = {
    id: "thread_section_create_handoff_seed",
    taskId: "thread_section_create_handoff_seed",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section create handoff seed",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now() - 1,
    updatedMs: Date.now() - 1,
    lastEventSummary: "Section create handoff seed",
  };
  const createdTask = {
    id: createdTaskId,
    taskId: createdTaskId,
    ...canonicalTaskState("idle"),
    title: "Keep this first prompt",
    preview: "Keep this first prompt",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now(),
    updatedMs: Date.now(),
    recencyMs: Date.now(),
    lastEventSummary: null,
    unseen: false,
  };
  const placement = {
    section: {
      id: sectionId,
      name: rootPath,
      repository: false,
    },
  };
  const createdDetail = {
    ...taskDetailFixture({
      model: "gpt-5.6-sol",
      reasoningEffort: "low",
    }),
    taskId: createdTaskId,
    task: createdTask,
  };
  const projection = {
    sections: [{
      id: sectionId,
      name: rootPath,
      repository: false,
      tasks: [activeListTask(seedTask)],
    }],
    unsectioned: [],
  };
  let resolveCreateRequested;
  let releaseCreateResponse;
  const createRequested = new Promise((resolve) => {
    resolveCreateRequested = resolve;
  });
  const createResponseReleased = new Promise((resolve) => {
    releaseCreateResponse = resolve;
  });
  let promptRequests = 0;
  let promptBody = null;

  await page.route(/\/api\/tasks(?:\?|$)/, async (route) => {
    if (route.request().method() !== "POST") {
      return route.fulfill({ json: projection });
    }
    expect(route.request().postDataJSON()).toMatchObject({
      cwd: rootPath,
      titleSource: "Keep this first prompt",
    });
    resolveCreateRequested();
    await createResponseReleased;
    return route.fulfill({
      json: createdTaskResponse(createdDetail, placement),
    });
  });
  await page.route(
    new RegExp(`/api/tasks/${createdTaskId}(?:\\?|$)`),
    (route) => route.fulfill({ json: createdDetail }),
  );
  await page.route("**/api/tasks/*/prompts", (route) => {
    promptRequests += 1;
    promptBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: createdTaskId,
        turnId: "turn-section-create-handoff",
        userMessageId: "message-section-create-handoff",
        steered: false,
      },
    });
  });
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );

  await page.goto(`/?section=${sectionId}`);
  await expect.poll(() => page.evaluate(() =>
    window.__sectionCreateHandoffSources.some((source) =>
      source.url.startsWith("/api/tasks/stream")
    )
  )).toBe(true);
  const sectionPrompt = page.locator(
    'caffold-section-detail textarea[name="prompt"]',
  );
  await sectionPrompt.fill("Keep this first prompt");
  await expect(
    page.locator("caffold-section-detail .task-new-form .task-primary-action-button"),
  ).toBeEnabled();
  await sectionPrompt.press("Enter");
  await createRequested;

  await page.evaluate(({ task, placement }) => {
    const source = window.__sectionCreateHandoffSources.find((candidate) =>
      candidate.url.startsWith("/api/tasks/stream")
    );
    source.emit("task-placed-at-top", { task, placement });
  }, { task: activeListTask(createdTask), placement });
  const createdTaskRow = page.locator(
    `caffold-active-task-row .task-row[data-task-id="${createdTaskId}"]`,
  );
  await expect(createdTaskRow).toBeVisible();
  await createdTaskRow.click();
  await expect(page).toHaveURL(`/tasks/${createdTaskId}`);
  await expect(page.locator("caffold-section-detail caffold-task-create")).toHaveCount(0);

  releaseCreateResponse();

  await expect.poll(() => promptRequests).toBe(1);
  expect(promptBody).toMatchObject({
    prompt: "Keep this first prompt",
    activeTurnId: null,
  });
});

test("falls back stale Section settings and applies targeted updates without reloading", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, { registryKey: "__sectionComposerSources" });
  await mockAgentModels(page);
  const sectionId = "section-composer-update";
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const task = {
    id: "thread_section_composer_update",
    taskId: "thread_section_composer_update",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section composer update",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section composer update",
  };
  let taskListReads = 0;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    taskListReads += 1;
    return route.fulfill({
      json: {
        sections: [{
          id: sectionId,
          name: rootPath,
          repository: false,
          composerSettings: {
            provider: "codex",
            model: "retired-model",
            effort: "retired-effort",
            speed: "default",
          },
          tasks: [activeListTask(task)],
        }],
        unsectioned: [],
      },
    });
  });
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );

  await page.goto(`/?section=${sectionId}`);
  const form = page.locator('caffold-section-detail .task-new-form[data-task-form="create"]');
  await expect(form.locator('input[name="model"]')).toHaveValue("gpt-5.6-sol");
  await expect(form.locator('input[name="effort"]')).toHaveValue("low");
  await expect(form.locator('input[name="speed"]')).toHaveValue("default");
  await expect.poll(() => page.evaluate(() =>
    window.__sectionComposerSources.some((source) =>
      source.url.startsWith("/api/tasks/stream")
    )
  )).toBe(true);

  await page.evaluate((id) => {
    const source = window.__sectionComposerSources.find((candidate) =>
      candidate.url.startsWith("/api/tasks/stream")
    );
    source.emit("section-composer-settings", {
      sectionId: id,
      composerSettings: {
        provider: "codex",
        model: "gpt-5.6-sol",
        effort: "xhigh",
        speed: "priority",
      },
    });
  }, sectionId);

  await expect(form.locator('input[name="model"]')).toHaveValue("gpt-5.6-sol");
  await expect(form.locator('input[name="effort"]')).toHaveValue("xhigh");
  await expect(form.locator('input[name="speed"]')).toHaveValue("priority");
  expect(taskListReads).toBe(1);
});

test("moves Section New to the agent whose model a Section update names", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, { registryKey: "__sectionAgentSwitchSources" });
  await installAgentCatalog(page);
  const sectionId = "section-agent-switch";
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const task = {
    id: "thread_section_agent_switch",
    taskId: "thread_section_agent_switch",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section agent switch",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section agent switch",
  };
  let createdBody = null;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    if (route.request().method() === "POST") {
      createdBody = route.request().postDataJSON();
      return route.fulfill({ json: createdTaskFixture() });
    }
    return route.fulfill({
      json: {
        sections: [{
          id: sectionId,
          name: rootPath,
          repository: false,
          composerSettings: {
            provider: "codex",
            model: "gpt-6-astra",
            effort: "max",
            speed: "default",
            permissionMode: "askForApproval",
          },
          tasks: [activeListTask(task)],
        }],
        unsectioned: [],
      },
    });
  });
  await page.route("**/api/tasks/*/prompts", (route) =>
    route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-section-agent-switch",
        userMessageId: "message-section-agent-switch",
        steered: false,
      },
    })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );

  await page.goto(`/?section=${sectionId}`);
  const form = page.locator('caffold-section-detail .task-new-form[data-task-form="create"]');
  const modelButton = form.getByRole("button", { name: /Choose model/ });
  const permissionButton = form.getByRole("button", { name: "Choose approval mode" });
  await expect(modelButton).toContainText("6 Astra · max");
  await expect(permissionButton).toContainText("Ask approval");
  await expect.poll(() => page.evaluate(() =>
    window.__sectionAgentSwitchSources.some((source) =>
      source.url.startsWith("/api/tasks/stream")
    )
  )).toBe(true);

  // Another Task in this Section started its turn on Claude.
  await page.evaluate((id) => {
    const source = window.__sectionAgentSwitchSources.find((candidate) =>
      candidate.url.startsWith("/api/tasks/stream")
    );
    source.emit("section-composer-settings", {
      sectionId: id,
      composerSettings: {
        provider: "claude",
        model: "opus[1m]",
        effort: "max",
        speed: "default",
        permissionMode: "auto",
      },
    });
  }, sectionId);

  await expect(modelButton).toContainText("Opus 5 with 1M context · max");
  await expect(permissionButton).toContainText("Automatic");
  const prompt = form.getByRole("textbox", { name: "New task prompt" });
  await prompt.fill("Continue on Claude");
  await expect(form.locator(".task-primary-action-button")).toBeEnabled();
  await prompt.press("Enter");

  await expect.poll(() => createdBody).not.toBeNull();
  expect(createdBody).toMatchObject({
    cwd: rootPath,
    provider: "claude",
    model: "opus[1m]",
    effort: "max",
    permissionMode: "auto",
  });
});

test("clears shared repository context when the selected Section loses capability", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, { registryKey: "__sectionDetailWatchSources" });
  await mockAgentModels(page);
  const sectionId = "section-context-rebind";
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const repository = { rootPath, branch: "main", dirty: false };
  const task = {
    id: "thread_section_context_rebind",
    taskId: "thread_section_context_rebind",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section context rebind",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: {
      rootPath,
      repositoryRootPath: rootPath,
      branch: "main",
      headSha: "0123456789abcdef0123456789abcdef01234567",
    },
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section context rebind",
  };
  let projection = {
    sections: [{
      id: sectionId,
      name: rootPath,
      repository: true,
      tasks: [activeListTask(task)],
    }],
    unsectioned: [],
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: projection })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );
  await page.route(/\/api\/git\/refs(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        refs: [
          { name: "main", kind: "local" },
          { name: "origin/main", kind: "remote" },
        ],
        currentRef: "main",
        defaultBaseRef: "origin/main",
        defaultHeadRef: "main",
      },
    })
  );
  await page.route(/\/api\/git\/compare(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository,
        baseRef: "origin/main",
        headRef: "main",
        additions: 0,
        deletions: 0,
        files: [],
      },
    })
  );

  await page.goto(
    `/?section=${sectionId}&surface=git&tool=compare&base=origin%2Fmain&head=main`,
  );
  const git = page.locator("caffold-task-git-layout");
  await expect(git).toBeVisible();
  await expect.poll(() =>
    git.evaluate((layout) => ({
      active: layout.active,
      rootPath: layout.repository?.rootPath ?? null,
    }))
  ).toEqual({ active: true, rootPath });

  projection = {
    sections: [{
      id: sectionId,
      name: rootPath,
      repository: false,
      tasks: [activeListTask({ ...task, worktree: null })],
    }],
    unsectioned: [],
  };
  await page.locator("caffold-active-task-list").evaluate((list) => {
    void list.loadTasks({ force: true });
  });

  await expect(page).toHaveURL(`/?section=${sectionId}`);
  await expect(page.locator("caffold-section-detail")).toBeVisible();
  await expect(git).toBeHidden();
  await expect.poll(() =>
    git.evaluate((layout) => ({
      active: layout.active,
      rootPath: layout.repository?.rootPath ?? null,
      watchScopePath: layout.watchScopePath ?? null,
    }))
  ).toEqual({ active: false, rootPath: null, watchScopePath: null });
  // Returning to the Section's New Task took the Git entry, so Back does not
  // reach a surface the Section no longer has.
  await page.goBack();
  await expect(page).toHaveURL("/");
});

test("keeps an open Review on the Section's files when the Section leaves Git", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const sectionId = "section-review-leaves-git";
  const rootPath = "frontend/tests/e2e/fixtures/home";
  const task = {
    id: "thread_section_review_leaves_git",
    taskId: "thread_section_review_leaves_git",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Section Review leaves Git",
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: {
      rootPath,
      repositoryRootPath: rootPath,
      branch: "main",
      headSha: "0123456789abcdef0123456789abcdef01234567",
    },
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "Section Review leaves Git",
  };

  const section = (repository) => ({
    sections: [{
      id: sectionId,
      name: rootPath,
      repository,
      tasks: [activeListTask(repository ? task : { ...task, worktree: null })],
    }],
    unsectioned: [],
  });
  let projection = section(true);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: projection })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );
  await page.route(/\/api\/git\/status(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        repository: { rootPath, branch: "main", dirty: false },
        files: [],
        additions: 0,
        deletions: 0,
      },
    })
  );
  await routeSectionFolder(page, rootPath, { git: null });

  await page.goto(`/?section=${sectionId}&surface=review`);
  const detail = page.locator("caffold-detail-layout");
  const viewSwitch = detail.locator("caffold-segmented-control[data-detail-view-switch]");
  await expect(viewSwitch.getByRole("button", { name: "Working Tree" }))
    .toHaveAttribute("aria-pressed", "true");

  projection = section(false);
  await page.locator("caffold-active-task-list").evaluate((list) => {
    void list.loadTasks({ force: true });
  });

  // Review stays, on the folder's files; only Git's views leave.
  await expect(page).toHaveURL(`/?section=${sectionId}&surface=review&nav=files&view=source`);
  await expect(viewSwitch.locator("button")).toHaveText(["New Task", "Review"]);
  await expect(viewSwitch.getByRole("button", { name: "Review" }))
    .toHaveAttribute("aria-pressed", "true");
  const review = detail.locator("caffold-task-review");
  await expect(
    review.locator('caffold-file-navigator button[data-file-tree-path$="README.md"]'),
  ).toBeVisible();
});
