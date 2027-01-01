import { copyFile, mkdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { repositoryPath } from "../../repository-paths.mjs";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import { elementHandles } from "../support/element-handles.js";
import { focusLook, pointerHovers } from "../support/focus-look.js";
import { taskDetailFixture } from "../support/task-api-fixture.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import { seedNoteLinkTask } from "../support/task-note-link-fixture.js";
import { installTaskReviewFixture } from "../support/task-review-fixture.js";
import { openCompletedTaskForReview } from "../support/task-review-test.js";
import {
  actionHintDialog,
  activateActionHint,
  enterActionHints,
} from "../support/action-hints.js";
import {
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  isScrolledToBottom,
  mockAgentModels,
  stabilizeDynamicText,
} from "../support/task-fixtures.js";

async function revealActionHintControl(control) {
  await control.scrollIntoViewIfNeeded();
  await control.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
}

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("a Task web preview opens the requested page directly and leaves the conversation in place", { tag: ["@all-viewports", "@webkit"] }, async ({ page, context, hasTouch }) => {
  const previewId = "7d3ec596-5133-4540-bb4b-6ca281834ccb";
  const path = "views/a%20b.html?day=1&day=2&q=x%2By+z#morning";
  const href = `/previews/${previewId}/${path}`;
  const localUrl = "http://127.0.0.1:5241";
  const url = `${localUrl}/${previewId}/`;
  const row = { previewId, url, title: "Week", description: "" };
  const fixture = await installTaskLoopFixture(page, {
    completedAssistantResponse: `[Week](${href})`,
  });
  await fixture.seedCompletedTask();
  fixture.events = fixture.events.filter((event) => event.id !== "event_11_duplicate");
  await context.route("**/api/previews", (route) => route.fulfill({
    json: {
      server: { localUrl, remote: { state: "off" } },
      groups: [{ kind: "task", id: fixture.taskId, name: "Planner", items: [row] }],
    },
  }));
  await context.route(`${url}**`, (route) => route.fulfill({ contentType: "text/html", body: '<p id="morning">Morning</p>' }));
  await page.goto(`/tasks/${fixture.taskId}`);

  const link = page.locator(".task-assistant-message").getByRole("link", { name: "Week" });
  await expect(link).toHaveAttribute("href", url + path);
  const opened = page.waitForEvent("popup");
  if (hasTouch) await link.tap();
  else await link.click();
  const destination = await opened;
  await expect(destination).toHaveURL(url + path);
  await expect(destination.locator("#morning")).toBeVisible();
  expect(await destination.evaluate(() => document.referrer)).toBe("");
  expect(await destination.evaluate(() => window.opener)).toBeNull();
  await destination.close();
  await expect(page).toHaveURL(`/tasks/${fixture.taskId}`);
  await expect(link).toBeVisible();
});

test("fits local Markdown images between the headings and keeps ordinary file links", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  const folder = `planner/.caffold/images-${testInfo.testId}`;
  const directory = repositoryPath("frontend/tests/e2e/fixtures/home/src", folder);
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(`${directory}/wide.svg`, '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="80"><rect width="1600" height="80" fill="#167c5c"/></svg>');
    await copyFile(repositoryPath("frontend/assets/icons/favicon-32.png"), `${directory}/작은 화면.png`);
    const links = [
      resolvedLink("Desktop", `${folder}/wide.svg`, `${folder}/wide.svg`),
      resolvedLink("Phone", "../preview-image.svg", "../preview-image.svg"),
    ];
    const fixture = await installTaskLoopFixture(page, {
      completedAssistantResponse: [
        "**넓은 화면**",
        `![Desktop](${folder}/wide.svg)`,
        "**공간이 줄어들면**",
        `![Tablet](./${folder}/작은%20화면.png)`,
        "**폰에서는**",
        "![Phone](../preview-image.svg)",
        "[Desktop file](" + links[0].target + ") · [Phone file](../preview-image.svg)",
      ].join("\n\n"),
      fileLinks: projectedFileLinks("item-10", links),
    });
    await fixture.seedCompletedTask();
    fixture.events = fixture.events.filter((event) => event.id !== "event_11_duplicate");
    fixture.updateTask({ cwdPath: "src/nested" });
    await page.goto(`/tasks/${fixture.taskId}`);

    const markdown = page.locator(".task-assistant-message caffold-markdown");
    const wide = markdown.locator('img[alt="Desktop"]');
    await expect(wide).toBeVisible();
    await expect(markdown.locator('img[alt="Tablet"]')).toHaveJSProperty("naturalWidth", 32);
    await expect(markdown.locator('img[alt="Phone"]')).toHaveJSProperty("naturalWidth", 80);
    const size = await wide.evaluate((image) => ({
      width: image.width,
      height: image.height,
      available: image.closest("p").clientWidth,
    }));
    expect(Math.abs(size.width - size.available)).toBeLessThanOrEqual(1);
    expect(Math.abs(size.height - size.width / 20)).toBeLessThanOrEqual(1);
    await expect(markdown.getByRole("link", { name: "Desktop file" })).toHaveAttribute("href", /review\?.*file=.*wide\.svg$/);
    await expect(markdown.getByRole("link", { name: "Phone file" })).toHaveAttribute("href", /review\?.*file=\.\.%2Fpreview-image\.svg$/);
    await captureReviewScreenshot(page, testInfo, "conversation-local-images");

    await markdown.getByRole("link", { name: "Desktop file" }).click();
    await expect(page).toHaveURL(reviewRoute(fixture.taskId, links[0].taskRelativePath));
    await page.goBack();
    await markdown.getByRole("link", { name: "Phone file" }).click();
    await expect(page).toHaveURL(reviewRoute(fixture.taskId, links[1].taskRelativePath));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("distinguishes the workspace root from an unknown image base", { tag: "@server-changes" }, async ({ page }) => {
  const fixture = await installTaskLoopFixture(page, {
    completedAssistantResponse: "![Sketch](preview-image.svg)",
  });
  await fixture.seedCompletedTask();
  fixture.updateTask({
    worktree: { ...fixture.task.worktree, rootPath: "" },
    cwdPath: "src",
  });
  await page.goto(`/tasks/${fixture.taskId}`);
  const markdown = page.locator(".task-assistant-message caffold-markdown");
  const image = markdown.getByRole("img", { name: "Sketch" });
  await expect(image).toHaveJSProperty("naturalWidth", 80);

  fixture.updateTask({ worktree: null, cwdPath: "" });
  await page.reload();
  await expect(image).toHaveJSProperty("naturalWidth", 80);

  fixture.updateTask({ cwdPath: null });
  await page.reload();
  await expect(markdown).toContainText("[Image: Sketch]");
  await expect(image).toHaveCount(0);
});

test("reads conversation pictures only through the workspace image routes and describes failures", { tag: ["@server-steady", "@webkit"] }, async ({ page }, testInfo) => {
  const home = repositoryPath("frontend/tests/e2e/fixtures/home");
  const folder = `.caffold/check-images-${testInfo.testId}`;
  const directory = `${home}/src/${folder}`;
  const outside = repositoryPath("frontend/assets/icons/favicon-32.png");
  await mkdir(directory, { recursive: true });
  try {
    await symlink(outside, `${directory}/outside.png`);
    await writeFile(`${directory}/broken.png`, "unreadable");
    await writeFile(`${directory}/large.png`, "");
    await truncate(`${directory}/large.png`, 10 * 1024 * 1024 + 1);
    const fixture = await installTaskLoopFixture(page, {
      completedAssistantResponse: [
        "![Relative](../preview-image.svg)",
        `![Absolute](${encodeURI(home)}/preview-image.svg)`,
        `![Outside](${encodeURI(outside)})`,
        `![Symlink](${folder}/outside.png)`,
        `![Bad image](${folder}/broken.png)`,
        `![Too large](${folder}/large.png)`,
        `![](${folder}/missing.png)`,
        "![Unsupported](planner.rs)",
        "![Malformed](bad%zz.png)",
        "![Above](../../outside.png)",
        "![External](https://example.invalid/tracker.png)",
        "![Host](//example.invalid/tracker.png)",
      ].join("\n\n"),
    });
    await fixture.seedCompletedTask();
    fixture.updateTask({ worktree: null, cwdPath: "src" });

    await page.route(/\/api\/task-image\?/, (route) => {
      const path = new URL(route.request().url()).searchParams.get("path");
      return path === "/tmp/planner-layout.png" ? route.fallback() : route.continue();
    });
    const unexpected = [];
    const responses = new Map();
    await page.route("**://example.invalid/**", (route) => route.abort());
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.hostname === "example.invalid" || (request.resourceType() === "image" && url.pathname.startsWith("/tasks/"))) {
        unexpected.push(url.href);
      }
    });
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (url.pathname === "/api/image" || url.pathname === "/api/task-image") {
        responses.set(url.searchParams.get("path"), response.ok());
      }
    });

    await page.goto(`/tasks/${fixture.taskId}`);
    const markdown = page.locator(".task-assistant-message caffold-markdown");
    await expect(markdown.getByRole("button", { name: "Preview Relative" })).toBeVisible();
    await expect(markdown.getByRole("button", { name: "Preview Absolute" })).toBeVisible();
    await expect(markdown.locator(".markdown-preview-image-placeholder")).toHaveText([
      "[Image: Outside]", "[Image: Symlink]", "[Image: Bad image]", "[Image: Too large]",
      "[Image]", "[Image: Unsupported]", "[Image: Malformed]", "[Image: Above]",
      "[Image: External]", "[Image: Host]",
    ]);
    await expect(markdown.locator("button")).toHaveCount(2);
    expect(responses.get("preview-image.svg")).toBe(true);
    expect(responses.get(`${home}/preview-image.svg`)).toBe(true);
    expect(responses.get(outside)).toBe(false);
    expect(responses.get(`src/${folder}/outside.png`)).toBe(false);
    expect(responses.get(`src/${folder}/broken.png`)).toBe(true);
    expect(responses.get(`src/${folder}/large.png`)).toBe(false);
    expect(responses.has("src/bad%zz.png")).toBe(false);
    expect(unexpected).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("keeps mixed-direction Markdown list markers inside the conversation", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  const source = [
    "10. **모델 메뉴**에 `Loading models...`와 긴 설명을 함께 표시합니다.",
    "",
    "11. 선택한 모델과 기존 줄바꿈을 확인합니다.",
    "",
    "### نتائج الاختبار",
    "",
    "- **تحقّق من المسار** `src/planner.rs` قبل المراجعة.",
    "",
    "- 항목 안의 한국어 문장도 읽을 수 있습니다.",
    "",
    "  - Nested list in English",
    "",
    "~~~text",
    "cargo test planner",
    "~~~",
  ].join("\n");
  const fixture = await installTaskLoopFixture(page, { completedAssistantResponse: source });
  await fixture.seedCompletedTask();
  await page.goto(`/tasks/${fixture.taskId}`);

  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const markdown = page.locator(".task-assistant-message caffold-markdown");
  const numbered = markdown.locator("ol");
  await expect(numbered).toBeVisible();
  const scroller = page.locator(".task-conversation-scroll");
  expect(await scroller.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await expect(numbered).toHaveCSS("direction", "ltr");
  await expect(numbered.locator("li").first()).toHaveCSS("direction", "ltr");
  const bulleted = markdown.locator(".markdown-body > ul");
  await expect(bulleted).toHaveCSS("direction", "rtl");
  await expect(bulleted.locator(":scope > li").last()).toHaveCSS("direction", "rtl");
  await expect(bulleted.locator("ul")).toHaveCSS("direction", "ltr");
  await expect(markdown.locator("code").first()).toHaveCSS("direction", "ltr");
  await captureReviewScreenshot(page, testInfo, "rtl-conversation-lists");
});

test("places each Markdown quote border on its reading start", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  const source = [
    "> أحيانًا تكشف نافذة صغيرة شيئًا.",
    ">",
    "> Some paragraphs inside the quote are in English.",
    "",
    "An intervening paragraph.",
    "",
    "> The next quotation starts in English.",
    "",
    "A second intervening paragraph.",
    "",
    "> - بند داخل اقتباس",
  ].join("\n");
  const fixture = await installTaskLoopFixture(page, { completedAssistantResponse: source });
  await fixture.seedCompletedTask();
  await page.goto(`/tasks/${fixture.taskId}`);

  const markdown = page.locator(".task-assistant-message caffold-markdown");
  const arabic = markdown.locator("blockquote").filter({ hasText: "أحيانًا تكشف نافذة" });
  await expect(arabic).toHaveCSS("border-right-width", "3px");
  await expect(arabic).toHaveCSS("border-left-width", "0px");
  await expect(arabic.getByText("Some paragraphs inside the quote are in English.")).toHaveCSS("direction", "ltr");

  const english = markdown.locator("blockquote").filter({ hasText: "The next quotation starts in English." });
  await expect(english).toHaveCSS("border-left-width", "3px");
  await expect(english).toHaveCSS("border-right-width", "0px");

  const quotedList = markdown.locator("blockquote").filter({ hasText: "بند داخل اقتباس" });
  await expect(quotedList).toHaveCSS("border-right-width", "3px");
  await expect(quotedList.locator("ul")).toHaveCSS("direction", "rtl");
  await captureReviewScreenshot(page, testInfo, "rtl-conversation-quotes");
});

test("keeps folded work before the final answer after a late unbound permission settlement", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse: "Implemented the planner changes and verified the tests.",
    taskId: "late-native-permission",
  });
  await scenario.seedCompletedTask();
  const answer = scenario.events.findLast((event) => event.type === "assistant_message");
  const terminal = scenario.events.findLast((event) => event.type === "turn_completed");
  expect(answer).toBeTruthy();
  expect(terminal).toBeTruthy();
  scenario.events = [
    ...scenario.events.filter((event) => event.id !== terminal.id),
    {
      id: "native-permission:resolved", taskId: scenario.taskId,
      type: "approval_resolved", summary: "Allowed",
      position: { anchorMs: answer.position.anchorMs + 1, index: 0 },
      payload: { approvalId: "native-permission", outcome: "accepted" },
    },
    { ...terminal, position: { anchorMs: answer.position.anchorMs + 2, index: 0 } },
  ];

  await page.goto(`/tasks/${scenario.taskId}`);
  const conversation = page.locator("caffold-conversation");
  const work = conversation.locator(".task-turn-work");
  const final = conversation.locator(".task-assistant-message").last();
  await expect(work).toHaveCount(1);
  await expect(final).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(work.locator('details[data-work-details-disclosure-key="root"]')).not.toHaveAttribute("open");
  // Read both rectangles in one frame; initial tail scrolling may still move
  // the viewport between separate asynchronous measurements.
  const ordered = await page.evaluate(([work, final]) =>
    work.getBoundingClientRect().bottom <= final.getBoundingClientRect().top,
  await elementHandles(conversation, [".task-turn-work", ".task-assistant-message"]));
  expect(ordered).toBe(true);
  await work.scrollIntoViewIfNeeded();
  await expect(work).toBeInViewport();
  await expect(final).toBeInViewport();
  await captureReviewScreenshot(page, testInfo, "tasks-work-before-final-after-approval");
  expect(scenario.pageErrors).toEqual([]);
});

test("opens resolved Markdown file links through Task Review with native link semantics", { tag: "@all-viewports" }, async ({
  context,
  page,
}, testInfo) => {
  const absoluteTarget = "/Users/taehoon/Workspace/rust/codger/src/planner.rs:60";
  const localLinks = [
    resolvedLink("Planner line", absoluteTarget, "planner.rs", 60),
    resolvedLink("Planner duplicate", absoluteTarget, "planner.rs", 60),
    resolvedLink(
      "Screenshot path",
      "/Users/taehoon/Library/Application Support/Caffold/data/worktrees/example/docs/review/policy.md:22",
      "planner.rs",
      22,
    ),
    resolvedLink("Column", "src/planner.rs:60:5", "planner.rs", 60),
    resolvedLink("Range", "src/planner.rs:60-70", "planner.rs", 60),
    resolvedLink("Hash range", "src/planner.rs#L60-L70", "planner.rs", 60),
    resolvedLink(
      "File URL",
      "file:///Users/taehoon/Workspace/rust/codger/src/planner.rs#L60",
      "planner.rs",
      60,
    ),
    resolvedLink("Encoded space", "src/space%20name.rs#L60", "space name.rs", 60),
    resolvedLink(
      "Parentheses Unicode",
      "src/괄호 (초안).rs#L60",
      "괄호 (초안).rs",
      60,
    ),
    resolvedLink("Literal hash filename", "notes#L12", "notes#L12"),
    resolvedLink("Outside Task", "../README.md", "../README.md"),
    resolvedLink("Deleted after render", "delta.rs", "delta.rs"),
    rejectedLink(
      "Malformed location",
      "bad.rs:0",
      "unsupported_or_malformed_location",
    ),
    rejectedLink("Missing file", "missing.rs", "not_found"),
    rejectedLink("Directory target", "directory", "not_regular_readable_file"),
    rejectedLink("Outside root", "../../secret.txt", "outside_root"),
  ];
  const completedAssistantResponse = [
    ...localLinks.map((link) => projectedLinkMarkdown(link)),
    "[External](https://example.com/docs)",
    "[Mail](mailto:reviewer@example.com)",
    "[Section](#review-ready)",
    "[Server health](/api/health)",
    "[Browser view](/tasks/thread_local_file_links/browser)",
  ].join("\n\n");

  await installTaskReviewFixture(page);
  const resolverRequests = [];
  page.on("request", (request) => {
    if (request.url().includes("/file-links/resolve")) {
      resolverRequests.push(request.url());
    }
  });
  const fileLinks = ["item-10", "event_11_duplicate"].flatMap((eventId) =>
    projectedFileLinks(eventId, localLinks),
  );
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse,
    fileLinks,
    taskId: "thread_local_file_links",
  });
  let deleteResolvedFile = false;
  await page.route(/\/api\/file(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    if (!deleteResolvedFile || url.searchParams.get("path") !== "src/delta.rs") {
      return route.fallback();
    }
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "not_found",
          message: "path was not found: src/delta.rs",
        },
      }),
    });
  });

  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);
  const browserLink = page.getByRole("link", { name: "Browser view" }).first();
  await expect(browserLink).toHaveAttribute("href", "/tasks/thread_local_file_links/browser");
  await expect(browserLink).not.toHaveAttribute("target", /.+/);

  const markdown = page.locator(
    '.task-assistant-message caffold-markdown',
  ).filter({ hasText: "Planner line" });
  await expect(markdown).toHaveAttribute("data-render-state", "markdown");
  const planner = markdown.getByRole("link", { name: "Planner line" });
  const outside = markdown.getByRole("link", { name: "Outside Task" });
  const deleted = markdown.getByRole("link", { name: "Deleted after render" });
  await expect(planner).toHaveAttribute(
    "href",
    `/tasks/${scenario.taskId}/review?nav=files&view=source&file=planner.rs&line=60`,
  );
  await expect(planner).not.toHaveAttribute("target", /.+/);
  for (const { label, line } of localLinks.filter(
    (link) => link.status === "resolved" && link.taskRelativePath === "planner.rs",
  )) {
    await expect(markdown.getByRole("link", { name: label, exact: true })).toHaveAttribute(
      "href",
      `/tasks/${scenario.taskId}/review?nav=files&view=source&file=planner.rs${line ? `&line=${line}` : ""}`,
    );
  }
  await expect(outside).toHaveAttribute(
    "href",
    `/tasks/${scenario.taskId}/review?nav=files&view=source&file=..%2FREADME.md`,
  );
  await expect(
    markdown.getByRole("link", { name: "Literal hash filename" }),
  ).toHaveAttribute(
    "href",
    `/tasks/${scenario.taskId}/review?nav=files&view=source&file=notes%23L12`,
  );
  await expect(markdown.getByRole("link", { name: "Encoded space" })).toHaveAttribute(
    "href",
    reviewRoute(scenario.taskId, "space name.rs", 60),
  );
  await expect(
    markdown.getByRole("link", { name: "Parentheses Unicode" }),
  ).toHaveAttribute(
    "href",
    reviewRoute(scenario.taskId, "괄호 (초안).rs", 60),
  );
  for (const { label } of localLinks.filter(
    (link) => link.status === "rejected",
  )) {
    await expect(markdown.getByRole("link", { name: label, exact: true })).toHaveCount(0);
    await expect(markdown).toContainText(label);
  }
  await expect(markdown.getByRole("link", { name: "External" })).toHaveAttribute(
    "target",
    "_blank",
  );
  await expect(markdown.getByRole("link", { name: "Mail" })).toHaveAttribute(
    "href",
    "mailto:reviewer@example.com",
  );
  await expect(markdown.getByRole("link", { name: "Section" })).toHaveAttribute(
    "href",
    "#review-ready",
  );
  await expect(markdown.getByRole("link", { name: "Server health" })).toHaveAttribute(
    "target",
    "_blank",
  );
  expect(resolverRequests).toEqual([]);

  await markdown.evaluate((element) => {
    element.dataset.reconnectProbe = "preserved";
  });
  await page.locator("caffold-conversation").evaluate((conversation) => {
    conversation.setSnapshot({
      ...conversation.snapshot,
      transportState: "reconnecting",
    });
  });
  await expect(markdown).toHaveAttribute("data-reconnect-probe", "preserved");
  await expect(markdown).toHaveAttribute("data-render-state", "markdown");
  await expect(markdown.locator(".markdown-fallback")).toHaveCount(0);

  const liveLink = resolvedLink("Live file", "live.rs:9", "live.rs", 9);
  const liveFileLinks = projectedFileLinks("event_live_file_link", [liveLink]);
  const liveMarkdownSource = projectedLinkMarkdown(liveLink);
  await page.evaluate(({ taskId, liveFileLinks, liveMarkdownSource }) => {
    const source = window.__caffoldMockEventSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${taskId}/stream`),
    );
    source.emit("task-event", {
      taskId,
      revision: 2,
      eventRevision: 2,
      event: {
        id: "event_live_file_link",
        taskId,
        type: "assistant_message",
        summary: "Live assistant response",
        payload: {
          phase: "final",
          text: liveMarkdownSource,
        },
        position: { anchorMs: Date.now(), index: 0 },
      },
      fileLinks: liveFileLinks,
    });
  }, { taskId: scenario.taskId, liveFileLinks, liveMarkdownSource });
  await expect(markdown).toHaveAttribute("data-reconnect-probe", "preserved");
  const liveMarkdown = page.locator(
    '.task-assistant-message caffold-markdown',
  ).filter({ hasText: "Live file" });
  await expect(liveMarkdown.getByRole("link", { name: "Live file" })).toHaveAttribute(
    "href",
    `/tasks/${scenario.taskId}/review?nav=files&view=source&file=live.rs&line=9`,
  );
  expect(resolverRequests).toEqual([]);

  if (testInfo.project.name === "desktop") {
    const popupPromise = context.waitForEvent("page");
    await planner.click({ modifiers: ["ControlOrMeta"] });
    const popup = await popupPromise;
    await expect(popup).toHaveURL(
      `/tasks/${scenario.taskId}/review?nav=files&view=source&file=planner.rs&line=60`,
    );
    await popup.close();
  }

  await revealActionHintControl(planner);
  await activateActionHint(page, /Open Planner line$/);
  await expect(page).toHaveURL(
    `/tasks/${scenario.taskId}/review?nav=files&view=source&file=planner.rs&line=60`,
  );
  const review = page.locator("caffold-task-review");
  const fileNavigator = review.locator("caffold-file-navigator");
  const viewer = review.locator("caffold-review-file-viewer");
  await expect(viewer).toContainText("pub fn plan");
  await expect
    .poll(() => viewer.locator('.code-row[data-line-number="60"]').evaluate(sourceLineIsVisible))
    .toBe(true);
  await expect(
    fileNavigator.locator('button[data-file-tree-path="src/planner.rs"]'),
  ).toHaveAttribute("aria-current", "true");

  await page.reload();
  await expect(page).toHaveURL(
    `/tasks/${scenario.taskId}/review?nav=files&view=source&file=planner.rs&line=60`,
  );
  await expect
    .poll(() => viewer.locator('.code-row[data-line-number="60"]').evaluate(sourceLineIsVisible))
    .toBe(true);
  await page.goBack();
  await expect(page).toHaveURL(`/tasks/${scenario.taskId}`);

  await outside.click();
  await expect(page).toHaveURL(
    `/tasks/${scenario.taskId}/review?nav=files&view=source&file=..%2FREADME.md`,
  );
  await expect(
    fileNavigator.locator('button[data-file-tree-path="README.md"]'),
  ).toHaveAttribute("aria-current", "true");
  await expect(viewer).toContainText("Fixture Home");

  await page.goBack();
  await expect(page).toHaveURL(`/tasks/${scenario.taskId}`);
  deleteResolvedFile = true;
  await deleted.click();
  await expect(page).toHaveURL(
    `/tasks/${scenario.taskId}/review?nav=files&view=source&file=delta.rs`,
  );
  await expect(viewer.locator(".error-panel")).toContainText(
    "This file could not be found.",
  );
});

test("keeps only recognized Caffold routes in the current tab", { tag: "@server-steady" }, async ({ page }) => {
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse: [
      "[Review](/tasks/next/review?nav=files)",
      "[Coordinator](/bots/coordinator)",
      "[Unknown](/tasks/next/unknown)",
      "[External](https://example.com/tasks/next)",
    ].join("\n\n"),
  });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);

  const markdown = page.locator(".task-assistant-message caffold-markdown");
  const review = markdown.getByRole("link", { name: "Review", exact: true });
  await expect(review).toHaveAttribute("href", "/tasks/next/review?nav=files");
  await expect(review).not.toHaveAttribute("target");

  const bot = markdown.getByRole("link", { name: "Coordinator" });
  await expect(bot).toHaveAttribute("href", "/bots/coordinator");
  await expect(bot).not.toHaveAttribute("target");

  const unknown = markdown.getByRole("link", { name: "Unknown" });
  await expect(unknown).toHaveAttribute("target", "_blank");

  const external = markdown.getByRole("link", { name: "External" });
  await expect(external).toHaveAttribute("target", "_blank");
  await expect(external).toHaveAttribute("rel", "noreferrer");
});

test("opens another Task from a conversation in the same document", { tag: "@server-changes" }, async ({ page }) => {
  const destination = taskDetailFixture();
  const address = `/tasks/${destination.taskId}`;
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse: `[Next task](${address})`,
  });
  await scenario.seedCompletedTask();
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([scenario.task, destination.task]) }),
  );
  await page.route(`**/api${address}`, (route) => route.fulfill({ json: destination }));
  await page.goto(`/tasks/${scenario.taskId}`);

  const link = page.getByRole("link", { name: "Next task" });
  await expect(link).not.toHaveAttribute("target");
  await expect(link).not.toHaveAttribute("rel");
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  await link.click();
  await expect(page).toHaveURL(address);
  await emitTaskDetailBootstrap(page, destination);
  const heading = page.getByRole("heading", { name: destination.task.title, exact: true });
  await expect(heading).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
});

test("opens a Note an agent message links in place, keeping Tasks selected", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await seedNoteLinkTask(page, "thread_note_links");
  await page.goto(`/tasks/${scenario.taskId}`);
  const markdown = noteLinkMarkdown(page);
  const note = markdown.getByRole("link", { name: "Storage decision" });
  const pair = markdown.getByRole("link", { name: "Storage beside Inbox" });
  await expect(note).toHaveAttribute("href", "/notes/storage");
  await expect(pair).toHaveAttribute("href", "/notes/storage?beside=inbox");
  for (const link of [note, pair]) {
    await expect(link).not.toHaveAttribute("target", /.+/);
  }
  await expect(markdown.getByRole("link", { name: "Settings" })).not.toHaveAttribute("target");

  const tabs = page.locator("caffold-task-workspace-navigation");
  const primaryNote = page.locator('caffold-note-document[data-note-side="primary"]');
  await note.click();
  await expect(page).toHaveURL("/notes/storage");
  await expect(tabs.getByRole("button", { name: "Tasks", exact: true })).toHaveAttribute(
    "aria-current",
    "",
  );
  await expect(primaryNote.locator("caffold-markdown-preview h1")).toHaveText("Storage");
  await page.goBack();
  await expect(page).toHaveURL(`/tasks/${scenario.taskId}`);

  await page.goForward();
  await expect(page).toHaveURL("/notes/storage");
  const notesTab = tabs.getByRole("button", { name: "Notes", exact: true });
  await notesTab.click();
  await expect(page).toHaveURL("/notes");
  await expect(notesTab).toHaveAttribute("aria-current", "");
  const tasksTab = tabs.getByRole("button", { name: "Tasks", exact: true });
  await tasksTab.click();
  await expect(page).toHaveURL("/notes/storage");
  await expect(tasksTab).toHaveAttribute("aria-current", "");
  await tasksTab.click();
  await expect(page).toHaveURL(`/tasks/${scenario.taskId}`);

  await revealActionHintControl(pair);
  await activateActionHint(page, /Open Storage beside Inbox$/);
  await expect(page).toHaveURL("/notes/storage?beside=inbox");
  await expect(primaryNote.locator("caffold-markdown-preview h1")).toHaveText("Storage");
  expect(scenario.pageErrors).toEqual([]);
});

test("returns to the conversation from its linked Note pair on a phone", { tag: "@phone" }, async ({
  page,
}) => {
  const scenario = await seedNoteLinkTask(page, "thread_note_links_phone");
  await page.goto(`/tasks/${scenario.taskId}`);
  const primaryNote = page.locator('caffold-note-document[data-note-side="primary"]');

  const pair = noteLinkMarkdown(page).getByRole("link", { name: "Storage beside Inbox" });
  await pair.click();
  await expect(page).toHaveURL("/notes/storage?beside=inbox");
  await expect(primaryNote.locator("caffold-markdown-preview h1")).toHaveText("Storage");
  await expect(page.locator('caffold-note-document[data-note-side="secondary"]')).toBeHidden();
  await primaryNote.getByRole("button", { name: "Back to task" }).click();
  await expect(page).toHaveURL(`/tasks/${scenario.taskId}`);
  await expect(pair).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL("/notes/storage?beside=inbox");
  await expect(primaryNote.getByRole("button", { name: "Back to task" })).toBeVisible();
  expect(scenario.pageErrors).toEqual([]);
});

test("owns final Markdown links without guessing fragments or stale bindings", { tag: "@all-viewports" }, async ({
  context,
  page,
}, testInfo) => {
  const wideCell = "wide".repeat(90);
  const markdownSource = [
    "[External docs](https://example.com/action-hint-external)",
    "",
    "[Duplicate](https://example.com/duplicate) [Duplicate](https://example.com/duplicate)",
    "",
    "[A deliberately long reference label that wraps inside narrow conversation panes](https://example.com/long-label)",
    "",
    "[Mail](mailto:reviewer@example.com)",
    "",
    "[App preferences](/settings?from=hint#keyboard)",
    "",
    "[Section](#review-ready)",
    "",
    '<a href="https://example.com/unnamed"></a>',
    "",
    '<a href="https://example.com/title-only" title="Title-only destination"></a>',
    "",
    "| Destination | Wide value |",
    "| --- | --- |",
    `| [Table docs](https://example.com/table) | ${wideCell} |`,
  ].join("\n");
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse: markdownSource,
    taskId: "thread_action_hint_markdown_links",
  });
  await context.route("https://example.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Action Hint destination</title>",
    }),
  );
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);

  const markdown = page.locator(
    ".task-assistant-message caffold-markdown",
  ).filter({ hasText: "External docs" });
  await expect(markdown).toHaveAttribute("data-render-state", "markdown");
  const linkTargets = await page.locator("caffold-app-shell").evaluate(
    (workspace) => workspace.actionHintScope().targets
      .filter((target) => target.controlKind === "link")
      .map(({ id, label }) => ({ id, label })),
  );
  const duplicateTargets = linkTargets.filter(
    ({ label }) => label === "Open Duplicate in a new tab",
  );
  expect(duplicateTargets).toHaveLength(2);
  expect(new Set(duplicateTargets.map(({ id }) => id)).size).toBe(2);
  expect(linkTargets.some(({ label }) => label.includes("Section"))).toBe(false);
  expect(linkTargets.some(({ label }) => label.includes("unnamed"))).toBe(false);
  expect(linkTargets.some(
    ({ label }) => label === "Open App preferences",
  )).toBe(true);
  expect(linkTargets.some(
    ({ label }) => label === "Open Title-only destination in a new tab",
  )).toBe(true);
  expect(linkTargets.every(
    ({ id }) => !id.includes("http") && !id.includes("mailto"),
  )).toBe(true);

  const external = markdown.locator(
    'a[href="https://example.com/action-hint-external"]',
  );
  await revealActionHintControl(external);
  let hint = await enterActionHints(page);
  let badge = hint.getByLabel(/Open External docs in a new tab$/);
  await expect(badge).toBeVisible();
  await expect(hint.getByLabel(/ — Open Working Tree$/)).toBeVisible();
  await expect(
    hint.getByLabel(/ — Expand (?:Worked for|Work details)/),
  ).toBeVisible();
  await captureReviewScreenshot(page, testInfo, "tasks-action-hint-links");
  const externalCode = await badge.getAttribute("data-action-hint-code");
  await external.evaluate((link) => {
    link.setAttribute("aria-label", "External docs renamed");
  });
  badge = hint.locator(`[data-action-hint-code="${externalCode}"]`);
  await expect(badge).toHaveAttribute(
    "aria-label",
    `${externalCode} — Open External docs renamed in a new tab`,
  );
  const externalPopupPromise = page.waitForEvent("popup");
  await page.keyboard.type(externalCode.toLowerCase());
  const externalPopup = await externalPopupPromise;
  await expect(externalPopup).toHaveURL(
    "https://example.com/action-hint-external",
  );
  await externalPopup.close();
  await external.evaluate((link) => {
    link.removeAttribute("aria-label");
  });

  const mail = markdown.getByRole("link", { name: "Mail" });
  await mail.evaluate((link) => {
    window.__caffoldMailHintClicks = 0;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      window.__caffoldMailHintClicks += 1;
    });
  });
  await revealActionHintControl(mail);
  await activateActionHint(page, /Open Mail in an email app$/);
  await expect.poll(() => page.evaluate(
    () => window.__caffoldMailHintClicks,
  )).toBe(1);

  const duplicates = markdown.getByRole("link", {
    name: "Duplicate",
    exact: true,
  });
  await revealActionHintControl(duplicates.first());
  hint = await enterActionHints(page);
  const duplicateBadges = hint.getByLabel(/Open Duplicate in a new tab$/);
  await expect(duplicateBadges).toHaveCount(2);
  const duplicateCodes = await duplicateBadges.evaluateAll((badges) =>
    badges.map((entry) => entry.dataset.actionHintCode)
  );
  expect(new Set(duplicateCodes).size).toBe(2);
  await page.keyboard.press("Escape");

  await revealActionHintControl(external);
  hint = await enterActionHints(page);
  const changedLinkBadge = hint.getByLabel(
    /Open External docs in a new tab$/,
  );
  const changedLinkCode = await changedLinkBadge.getAttribute(
    "data-action-hint-code",
  );
  expect(changedLinkCode).toBeTruthy();
  await external.evaluate((link) => {
    link.setAttribute("href", "https://example.com/changed-after-snapshot");
  });
  await expect(actionHintDialog(page)).toBeVisible();
  await expect(hint.locator(
    `[data-action-hint-code="${changedLinkCode}"]`,
  )).toHaveCount(0);
  await markdown.getByRole("link", { name: "External docs" }).evaluate((link) => {
    link.setAttribute("href", "https://example.com/action-hint-external");
  });
  await expect(hint.getByLabel(/Open External docs in a new tab$/))
    .toHaveCount(0);
  await page.keyboard.press("Escape");

  await revealActionHintControl(external);
  hint = await enterActionHints(page);
  await expect(hint.getByLabel(/Open External docs in a new tab$/)).toBeVisible();
  // Text written after a finished block leaves that block's links in place, so
  // the shown hint stays.
  await markdown.evaluate((element, source) => {
    element.markdown = `${source}\n\nWritten after the links.`;
  }, markdownSource);
  await expect(markdown).toContainText("Written after the links.");
  await expect(hint.getByLabel(/Open External docs in a new tab$/)).toBeVisible();

  // Markdown drawn again from its start replaces its links, so the shown hint
  // is withdrawn.
  await markdown.evaluate((element, source) => {
    element.markdown = `Rewritten.\n\n${source}`;
  }, markdownSource);
  await expect(actionHintDialog(page)).toBeVisible();
  await expect(hint.getByLabel(/Open External docs in a new tab$/))
    .toHaveCount(0);
  await expect(markdown).toHaveAttribute("data-render-state", "markdown");
  await page.keyboard.press("Escape");

  const tableScroll = markdown.locator(".markdown-table-scroll");
  const tableLink = tableScroll.getByRole("link", { name: "Table docs" });
  await revealActionHintControl(tableScroll);
  await expect(tableLink).toHaveAttribute("target", "_blank");
  await expect.poll(() => tableScroll.evaluate(
    (element) => element.scrollWidth > element.clientWidth,
  )).toBe(true);
  hint = await enterActionHints(page);
  await expect(hint.getByLabel(/Open Table docs in a new tab$/)).toBeVisible();
  await tableScroll.evaluate((element) => {
    element.scrollLeft = Math.min(80, element.scrollWidth - element.clientWidth);
  });
  await expect(actionHintDialog(page)).toBeVisible();
  await page.keyboard.press("Escape");

  await tableScroll.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
    return new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
  });
  hint = await enterActionHints(page);
  await expect(hint.getByLabel(/Open Table docs in a new tab$/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await tableScroll.evaluate((element) => {
    element.scrollLeft = 0;
    return new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
  });
  hint = await enterActionHints(page);
  await expect(hint.getByLabel(/Open Table docs in a new tab$/)).toBeVisible();
  await page.keyboard.press("Escape");

  const settings = markdown.getByRole("link", { name: "App preferences" });
  await revealActionHintControl(settings);
  await activateActionHint(page, /Open App preferences$/);
  await expect(page).toHaveURL("/settings");
});

function resolvedLink(label, target, taskRelativePath, line = null) {
  return {
    label,
    authoredTarget: target,
    target: canonicalTarget(taskRelativePath, line),
    status: "resolved",
    path: `src/${taskRelativePath}`,
    taskRelativePath,
    ...(line ? { line } : {}),
  };
}

function rejectedLink(label, target, reason) {
  return { label, target, status: "rejected", reason };
}

function projectedLinkMarkdown(link) {
  return link.status === "resolved"
    ? `[${link.label}](${link.target})`
    : link.label;
}

function projectedFileLinks(eventId, links) {
  return links.map((link, linkId) => ({
      eventId,
      linkId,
      target: link.target,
      status: link.status,
      ...(link.status === "resolved"
        ? {
            path: link.path,
            taskRelativePath: link.taskRelativePath,
            ...(link.line ? { line: link.line } : {}),
          }
        : { reason: link.reason }),
    }));
}

function canonicalTarget(path, line) {
  const encodedPath = path
    .split("/")
    .map((segment) =>
      encodeURIComponent(segment).replace(/[!'()*]/g, (character) =>
        `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join("/");
  return `${encodedPath}${line ? `#L${line}` : ""}`;
}

function reviewRoute(taskId, path, line = null) {
  const query = new URLSearchParams({ nav: "files", view: "source", file: path });
  if (line) {
    query.set("line", `${line}`);
  }
  return `/tasks/${taskId}/review?${query}`;
}

function sourceLineIsVisible(row) {
  const scroller = row.closest(".code-lines");
  if (!scroller) {
    return false;
  }
  const scrollerRect = scroller.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  return rowRect.top >= scrollerRect.top && rowRect.bottom <= scrollerRect.bottom;
}

function noteLinkMarkdown(page) {
  return page.locator(".task-assistant-message caffold-markdown").filter({
    hasText: "Saved it as",
  });
}

test("preserves ordered-list starts through Task Markdown sanitization", { tag: "@server-steady" }, async ({ page }) => {
  const completedAssistantResponse = [
    "1. First",
    "",
    "- detail",
    "",
    "2. Second",
    "",
    "- detail",
    "",
    "3. Third",
  ].join("\n");
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse,
    taskId: "thread_ordered_list_starts",
  });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);

  const tasksPage = page.locator("caffold-tasks-page");
  const assistantMarkdown = tasksPage.locator(
    '.task-assistant-message caffold-markdown',
  );
  await expect(assistantMarkdown).toHaveAttribute("data-render-state", "markdown");
  await expect(assistantMarkdown.locator("ol")).toHaveCount(3);
  await expect(assistantMarkdown.locator("ul")).toHaveCount(2);
  expect(
    await assistantMarkdown.locator("ol").evaluateAll((lists) =>
      lists.map((list) => ({
        effectiveStart: list.start,
        start: list.getAttribute("start"),
        text: list.textContent.trim(),
      })),
    ),
  ).toEqual([
    { effectiveStart: 1, start: null, text: "First" },
    { effectiveStart: 2, start: "2", text: "Second" },
    { effectiveStart: 3, start: "3", text: "Third" },
  ]);

  await tasksPage.evaluate(() => {
    const probes = [
      {
        id: "fifth",
        markdown: "5. Fifth",
      },
      {
        id: "attributes",
        markdown: [
          '<ol start="7" class="discard" data-extra="discard" onclick="discard()"><li id="discard">Valid</li></ol>',
          "",
          '<ol start="not-an-integer"><li>Malformed</li></ol>',
          "",
          '<ol start="+8"><li>Plus-prefixed</li></ol>',
          "",
          '<ol start=" 9"><li>Whitespace-prefixed</li></ol>',
          "",
          '<ol start="-2" aria-label="discard"><li>Negative</li></ol>',
          "",
          '<ul start="4" data-extra="discard"><li>Wrong element</li></ul>',
        ].join("\n"),
      },
      {
        id: "list-features",
        markdown: [
          "1. One",
          "2. Two",
          "",
          "- Parent",
          "  - Nested detail",
          "",
          "- [x] Complete",
          "- [ ] Pending",
        ].join("\n"),
      },
    ];

    for (const { id, markdown } of probes) {
      const probe = document.createElement("caffold-markdown");
      probe.dataset.testProbe = id;
      probe.hidden = true;
      probe.markdown = markdown;
      document.body.append(probe);
    }
  });

  const fifth = page.locator('caffold-markdown[data-test-probe="fifth"]');
  await expect(fifth).toHaveAttribute("data-render-state", "markdown");
  await expect(fifth.locator("ol")).toHaveAttribute("start", "5");
  expect(await fifth.locator("ol").evaluate((list) => list.start)).toBe(5);

  const attributes = page.locator('caffold-markdown[data-test-probe="attributes"]');
  await expect(attributes).toHaveAttribute("data-render-state", "markdown");
  expect(
    await attributes.locator("ol").evaluateAll((lists) =>
      lists.map((list) => ({
        attributes: [...list.attributes].map((attribute) => attribute.name).sort(),
        direction: list.getAttribute("dir"),
        effectiveStart: list.start,
        itemAttributes: [...list.querySelector("li").attributes].map(
          (attribute) => attribute.name,
        ),
        start: list.getAttribute("start"),
      })),
    ),
  ).toEqual([
    { attributes: ["dir", "start"], direction: "auto", effectiveStart: 7, itemAttributes: [], start: "7" },
    { attributes: ["dir"], direction: "auto", effectiveStart: 1, itemAttributes: [], start: null },
    { attributes: ["dir"], direction: "auto", effectiveStart: 1, itemAttributes: [], start: null },
    { attributes: ["dir"], direction: "auto", effectiveStart: 1, itemAttributes: [], start: null },
    { attributes: ["dir", "start"], direction: "auto", effectiveStart: -2, itemAttributes: [], start: "-2" },
  ]);
  await expect(attributes.locator("ul")).toHaveAttribute("dir", "auto");
  expect(
    await attributes.locator("ul").evaluate((list) =>
      [...list.attributes].map((attribute) => attribute.name),
    ),
  ).toEqual(["dir"]);

  const listFeatures = page.locator(
    'caffold-markdown[data-test-probe="list-features"]',
  );
  await expect(listFeatures).toHaveAttribute("data-render-state", "markdown");
  await expect(listFeatures.locator("ol > li")).toHaveCount(2);
  expect(await listFeatures.locator("ol").evaluate((list) => list.start)).toBe(1);
  await expect(listFeatures.locator("ul ul > li")).toHaveText("Nested detail");
  const checkboxes = listFeatures.locator('input[type="checkbox"]');
  await expect(checkboxes).toHaveCount(2);
  await expect(checkboxes.first()).toBeChecked();
  await expect(checkboxes.last()).not.toBeChecked();
  await expect(checkboxes.first()).toBeDisabled();
  await expect(checkboxes.last()).toBeDisabled();
});

test("names the work an agent did that Caffold draws no surface for", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page, {
    taskId: "019fd747-1247-7bb0-998b-9aec53bdf7f3",
  });
  await scenario.seedCompletedTask();
  scenario.events = scenario.events.concat([
    scenario.eventRecord(
      "event_web_search",
      "other_work",
      "web_search: completed",
      {
        taskId: scenario.taskId,
        turnId: "turn_1",
        itemId: "tool_web_search",
        name: "web_search",
        status: "completed",
      },
      20,
    ),
    scenario.eventRecord(
      "event_mcp_probe",
      "other_work",
      "inspector.probe: failed",
      {
        taskId: scenario.taskId,
        turnId: "turn_1",
        itemId: "tool_mcp_probe",
        name: "inspector.probe",
        status: "failed",
      },
      21,
    ),
  ]);

  await page.goto(`/tasks/${scenario.taskId}`);
  const tasksPage = page.locator("caffold-tasks-page");
  const workSummary = tasksPage.locator(
    "caffold-work-details > details > summary",
  );

  await workSummary.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await workSummary.evaluate((element) => element.blur());
  const resting = await focusLook(workSummary);
  await workSummary.hover();
  const hovered = await focusLook(workSummary);
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift");
  await workSummary.evaluate((element) => element.focus());
  expect(await workSummary.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  const focused = await focusLook(workSummary);
  expect(focused).not.toEqual(resting);
  expect(hovered).toEqual(await pointerHovers(page) ? focused : resting);
  if (await pointerHovers(page)) {
    await workSummary.click();
  } else {
    // A tap leaves :hover on the summary, which a touch screen does not draw.
    await workSummary.evaluate((element) => element.blur());
    await workSummary.tap();
    expect(await focusLook(workSummary)).toEqual(resting);
  }

  const toolCalls = tasksPage.locator(
    '.task-work-details-item[data-event-type="other_work"]',
  );
  await expect(toolCalls).toHaveCount(2);

  // The agent's own name for the work, not a summary line restating it.
  const searched = toolCalls.filter({ hasText: "web_search" });
  await expect(searched.locator("header strong")).toHaveText("web_search");
  await expect(searched).toContainText("Status: completed");
  await expect(searched).toHaveAttribute("data-tool-tone", "neutral");

  // Work that failed reads as failed, the way every other failure here does.
  const probed = toolCalls.filter({ hasText: "inspector.probe" });
  await expect(probed.locator("header strong")).toHaveText("inspector.probe");
  await expect(probed).toContainText("Status: failed");
  await expect(probed).toHaveAttribute("data-tool-tone", "danger");

  // Each printed output of the open work scrolls as a surface of its own.
  const surfaceLabels = await tasksPage
    .locator("caffold-conversation")
    .evaluate((conversation) =>
      conversation.scrollSurfaceScope().surfaces.map(({ label }) => label),
    );
  expect(surfaceLabels).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/^web_search output \d+$/),
      expect.stringMatching(/^inspector\.probe output \d+$/),
    ]),
  );
});

test("shows a prompt as the characters a person typed", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const prompt = [
    "# Not a heading",
    "",
    "**Not bold**   keeps   its   spacing",
    "",
    "```sh",
    `printf '<user> & "quoted"'`,
    "```",
    "",
    "[Not a link](docs/review/policy.md#L22)",
    `unbroken-${"segment".repeat(24)}`,
  ].join("\n");
  const scenario = await installTaskLoopFixture(page, {
    taskId: "thread_plain_prompt",
  });
  await scenario.seedCompletedTask();
  scenario.events = scenario.events.map((event) =>
    event.id === "event_1_user"
      ? { ...event, payload: { ...event.payload, content: [], text: prompt } }
      : event,
  );
  await page.goto(`/tasks/${scenario.taskId}`);

  const tasksPage = page.locator("caffold-tasks-page");
  const userMessage = tasksPage.locator('.task-message[data-message-role="user"]');
  const bubble = userMessage.locator(".task-user-message-content");
  const promptText = userMessage.locator(".task-user-message-text");
  await expect(
    tasksPage.locator('.task-assistant-message caffold-markdown'),
  ).toHaveAttribute("data-render-state", "markdown");

  await expect(userMessage.locator("caffold-markdown")).toHaveCount(0);
  expect(await promptText.evaluate((element) => element.textContent)).toBe(prompt);
  expect(
    await promptText.evaluate((element) => ({
      markup: element.childElementCount,
      whiteSpace: getComputedStyle(element).whiteSpace,
    })),
  ).toEqual({ markup: 0, whiteSpace: "pre-wrap" });

  const layout = await bubble.evaluate((element, scroller) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const inner =
      box.height -
      parseFloat(style.paddingTop) -
      parseFloat(style.paddingBottom);
    return {
      containedInScroller:
        box.right <= scroller.getBoundingClientRect().right + 0.5,
      renderedLines: Math.round(inner / parseFloat(style.lineHeight)),
      wrapsInsteadOfOverflowing: element.scrollWidth <= element.clientWidth,
    };
  }, await page.locator(".task-conversation-scroll").elementHandle());
  expect(layout.containedInScroller).toBe(true);
  expect(layout.wrapsInsteadOfOverflowing).toBe(true);
  expect(layout.renderedLines).toBeGreaterThanOrEqual(prompt.split("\n").length);

  await promptText.scrollIntoViewIfNeeded();
  await stabilizeDynamicText(page);
  await captureReviewScreenshot(page, testInfo, "tasks-plain-text-prompt");
  expect(scenario.pageErrors).toEqual([]);
});

test("renders an agent message that ends where its text ends", { tag: "@all-viewports" }, async ({
  page,
}) => {
  // Every block inside a rendered Markdown message carries a margin so the
  // blocks stand apart. The outermost two must give theirs back, or the message
  // reads as though the writer left a blank line at the end they never typed.
  const scenario = await installTaskLoopFixture(page, {
    taskId: "019fd747-1247-7bb0-998b-9aec53bdf7f4",
  });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);
  const tasksPage = page.locator("caffold-tasks-page");
  await expect(
    tasksPage.locator('.task-assistant-message caffold-markdown'),
  ).toHaveAttribute("data-render-state", "markdown");

  const edges = await tasksPage.locator(
    ".task-assistant-message .markdown-body",
  ).evaluate((body) => {
    return {
      marginTop: getComputedStyle(body.firstElementChild).marginTop,
      marginBottom: getComputedStyle(body.lastElementChild).marginBottom,
    };
  });

  expect(edges).toEqual({ marginTop: "0px", marginBottom: "0px" });
});

test("presents a completed canonical turn without duplicate or unsafe content", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const contextPath = "Users/taehoon/Workspace/rust/codger";
  const scenario = await installTaskLoopFixture(page, {
    contextPath,
    taskId: "019fd747-1247-7bb0-998b-9aec53bdf7f2",
  });
  const { taskId } = scenario;
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${taskId}`);

  const tasksPage = page.locator("caffold-tasks-page");
  await expect(tasksPage.locator('.task-assistant-message')).toContainText(
    "The planner changes are ready to review.",
  );
  const assistantMarkdown = tasksPage.locator(
    '.task-assistant-message caffold-markdown',
  );
  await expect(assistantMarkdown).toHaveAttribute("data-render-state", "markdown");
  await expect(assistantMarkdown.locator("h2")).toHaveText("Review ready");
  await expect(assistantMarkdown.locator("strong")).toHaveText("ready");
  await expect(assistantMarkdown.locator("li")).toHaveCount(2);
  await expect(assistantMarkdown.locator("pre code")).toHaveText("cargo test");
  await expect(assistantMarkdown.getByRole("link", { name: "Planner notes" })).toHaveAttribute(
    "href",
    "https://example.com/planner",
  );
  await expect(assistantMarkdown.locator("table")).toContainText("Planner");
  await expect(assistantMarkdown).toContainText("Malformed **marker stays readable.");
  await expect
    .poll(() =>
      assistantMarkdown.evaluate((element) => {
        const body = element.shadowRoot.querySelector(".markdown-body");
        return body.scrollWidth <= body.clientWidth;
      }),
    )
    .toBe(true);

  await tasksPage.evaluate(() => {
    const probe = document.createElement("caffold-markdown");
    probe.id = "unsafe-markdown-probe";
    probe.hidden = true;
    probe.markdown = "[unsafe](javascript:alert(1))";
    document.body.append(probe);
  });
  const unsafeProbe = page.locator("#unsafe-markdown-probe");
  await expect(unsafeProbe).toHaveAttribute("data-render-state", "markdown");
  await expect(unsafeProbe.locator("a")).toHaveCount(0);

  await expect(tasksPage.locator(".task-assistant-message")).toHaveCount(1);
  await expect(
    tasksPage.locator(
      '.task-assistant-message caffold-assistant-message[data-message-phase="final"]',
    ),
  ).toHaveCount(1);
  await expect(tasksPage.locator(".task-assistant-message")).not.toContainText(
    "I am checking the planner diff",
  );
  await expect(tasksPage.locator(".task-turn-work")).toContainText("Worked for");
  // The two commands in a row fold into one group, which counts as one.
  await expect(tasksPage.locator(".task-turn-work")).toContainText("6 updates");
  await expect(
    tasksPage.locator("caffold-work-details > details"),
  ).not.toHaveAttribute("open", "");
  await expect
    .poll(() =>
      page.locator("caffold-conversation").evaluate((conversation) => {
        const work = conversation.shadowRoot.querySelector(".task-turn-work");
        const assistant = conversation.shadowRoot.querySelector(".task-assistant-message");
        const position = work && assistant ? work.compareDocumentPosition(assistant) : 0;
        return Boolean(position & Node.DOCUMENT_POSITION_FOLLOWING);
      }),
    )
    .toBe(true);
  await expect(tasksPage.locator(".task-work-details-item")).toHaveCount(0);

  const workDetails = tasksPage.locator("caffold-work-details > details");
  const workSummary = workDetails.locator(":scope > summary");
  await workSummary.scrollIntoViewIfNeeded();
  const conversationScroller = await page.locator(".task-conversation-scroll").elementHandle();
  const summaryOffset = () => workSummary.evaluate(
    (summary, scroller) => summary.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
    conversationScroller,
  );
  const beforeOpen = await summaryOffset();
  await workSummary.click();
  await expect(workDetails).toHaveAttribute("open", "");
  await expect(tasksPage.locator(".task-work-details-item")).toHaveCount(6);
  await expect.poll(async () => Math.abs(await summaryOffset() - beforeOpen)).toBeLessThanOrEqual(1);
  await expect(
    tasksPage.locator('.task-work-details-item[data-event-type="assistant_message"]'),
  ).toContainText("I am checking the planner diff");
  await expect(tasksPage.locator('.task-work-details-item[data-event-type="reasoning"]')).toContainText(
    "Checked the planner diff.",
  );
  await expect(tasksPage.locator('.task-work-details-item[data-event-type="plan"]')).toContainText(
    "Run focused tests",
  );

  const commandGroup = tasksPage.locator(
    ".task-work-details-run-group > caffold-run-group > details",
  );
  await commandGroup.locator(":scope > summary").click();
  await expect(commandGroup).toHaveAttribute("open", "");
  const completedCommand = commandGroup.locator(
    '.task-run-group-item:has(> caffold-command[data-command-status="completed"])',
  );
  const completedCommandRow = completedCommand.locator(
    "caffold-command",
  );
  const completedCommandAction = completedCommandRow.getByRole("button", {
    name: "View output",
  });
  await expect(completedCommand.locator("details")).toHaveCount(0);
  await expect(completedCommandRow).toContainText("Completed");
  await expect(completedCommandRow).toContainText("cargo test");
  await expect(completedCommandRow).toContainText("1s");
  await expect(completedCommandRow).not.toContainText("test result: ok");

  await completedCommandAction.click({ trial: true });
  const conversationScrollBeforeDialog = await tasksPage
    .locator(".task-conversation-scroll")
    .evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
    }));
  const commandRowHeight = await completedCommand.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  await completedCommandAction.click();
  const commandOutput = tasksPage.locator("caffold-command-dialog > caffold-content-dialog");
  const commandDialog = commandOutput.locator(":scope > dialog");
  const commandDialogClose = commandDialog.getByRole("button", {
    name: "Close command output",
  });
  await expect(commandDialog).toHaveAttribute("open", "");
  await expect(
    commandDialogClose.locator(".content-dialog-close-icon"),
  ).toBeVisible();
  await expect
    .poll(() =>
      commandDialogClose.evaluate((button) => {
        const { width, height } = button.getBoundingClientRect();
        return Math.abs(width - height);
      }),
    )
    .toBeLessThan(1);
  await expect(commandOutput).toContainText("cargo test");
  await expect(commandOutput).toContainText("Working directory");
  await expect(commandOutput).toContainText("src");
  await expect(commandOutput).toContainText("Completed");
  await expect(commandOutput).toContainText("1s");
  await expect(commandOutput).toContainText("Exit code");
  await expect(commandOutput).toContainText("test result: ok");

  const completedCommandOutput = commandOutput.locator(".task-command-dialog-output pre");
  await expect
    .poll(() =>
      completedCommandOutput.evaluate(
        (element) => element.scrollWidth > element.clientWidth,
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      commandOutput.locator(".task-command-dialog-body").evaluate(
        (element) => element.scrollHeight > element.clientHeight,
      ),
    )
    .toBe(true);
  const commandDialogBody = commandOutput.locator(".task-command-dialog-body");
  await expect
    .poll(() =>
      commandDialogBody.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        return element.scrollTop;
      }),
    )
    .toBeGreaterThan(0);
  await expect
    .poll(() =>
      tasksPage.locator(".task-conversation-scroll").evaluate((element) => ({
        scrollHeight: element.scrollHeight,
        scrollTop: element.scrollTop,
      })),
    )
    .toEqual(conversationScrollBeforeDialog);
  await captureReviewScreenshot(page, testInfo, "tasks-command-output");

  await commandDialogClose.click();
  await expect(commandDialog).not.toHaveAttribute("open", "");
  await expect
    .poll(() => commandDialogBody.evaluate((element) => element.scrollTop))
    .toBe(0);
  await expect(completedCommandAction).toBeFocused();
  await expect
    .poll(() => completedCommand.evaluate((element) => element.getBoundingClientRect().height))
    .toBeCloseTo(commandRowHeight, 1);

  await test.step("resets after opening when a hidden scroller ignores reset", async () => {
    await completedCommandAction.click();
    await commandDialogBody.evaluate((element) => {
      let prototype = Object.getPrototypeOf(element);
      let descriptor = null;
      while (prototype && !descriptor) {
        descriptor = Object.getOwnPropertyDescriptor(prototype, "scrollTop");
        prototype = Object.getPrototypeOf(prototype);
      }
      if (!descriptor?.get || !descriptor?.set) {
        throw new Error("scrollTop accessors are unavailable");
      }
      Object.defineProperty(element, "scrollTop", {
        configurable: true,
        get() {
          return descriptor.get.call(this);
        },
        set(value) {
          if (Number(value) === 0 && !this.assignedSlot?.closest("dialog")?.open) {
            return;
          }
          descriptor.set.call(this, value);
        },
      });
      element.scrollTop = element.scrollHeight;
    });
    await expect
      .poll(() => commandDialogBody.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);

    await commandDialogClose.click();
    await completedCommandAction.click();
    await expect
      .poll(() => commandDialogBody.evaluate((element) => element.scrollTop))
      .toBe(0);
    await commandDialogBody.evaluate((element) => {
      delete element.scrollTop;
    });
    await commandDialogClose.click();
  });

  const failedCommand = commandGroup.locator(
    '.task-run-group-item:has(> caffold-command[data-command-status="failed"])',
  );
  const failedCommandRow = failedCommand.locator(
    "caffold-command",
  );
  const failedCommandAction = failedCommandRow.getByRole("button", {
    name: "View output",
  });
  await expect(failedCommandRow).toContainText("Failed");
  await expect(failedCommandRow).toContainText("Exit 101");
  await failedCommandAction.click();
  await expect(commandOutput).toHaveAttribute("data-command-status", "failed");
  await expect
    .poll(() => commandDialogBody.evaluate((element) => element.scrollTop))
    .toBe(0);
  await expect(commandOutput).toContainText("cargo test --package missing");
  await expect(commandOutput).toContainText("2s");
  await expect(commandOutput).toContainText("101");
  await expect(commandOutput).toContainText("package `missing` was not found");
  await page.keyboard.press("Escape");
  await expect(commandDialog).not.toHaveAttribute("open", "");
  await expect(failedCommandAction).toBeFocused();

  await failedCommandAction.click();
  await expect(commandDialog).toHaveAttribute("open", "");
  await page.mouse.click(1, 1);
  await expect(commandDialog).not.toHaveAttribute("open", "");
  await expect(failedCommandAction).toBeFocused();
  await expect
    .poll(() =>
      tasksPage.evaluate(
        (element) =>
          document.documentElement.scrollWidth <= document.documentElement.clientWidth &&
          element.scrollWidth <= element.clientWidth,
      ),
    )
    .toBe(true);

  const workItemOrder = await tasksPage.locator(".task-work-details-item").evaluateAll((items) =>
    items.map((item) => item.getAttribute("data-event-type")),
  );
  expect(workItemOrder).toEqual([
    "approval_resolved",
    "reasoning",
    "plan",
    "command_execution",
    "file_change",
    "assistant_message",
  ]);
  await expect(tasksPage.locator('.task-work-details-item[data-event-type="file_change"]')).toContainText(
    "2 file change updates",
  );
  await expect(tasksPage.locator('.task-work-details-item[data-event-type="file_change"]')).toContainText(
    "src/planner.rs",
  );
  await expect(tasksPage.locator('.task-work-details-item[data-event-type="file_change"]')).toContainText(
    "tests/planner.rs",
  );
  await expect(tasksPage.locator('.task-work-details-item[data-event-type="file_change"]')).toContainText(
    "src/lib.rs",
  );
  await stabilizeDynamicText(page);
  await captureReviewScreenshot(page, testInfo, "tasks-work-details");

  await tasksPage.locator("caffold-work-details > details > summary").click();
  await expect(
    tasksPage.locator("caffold-work-details > details"),
  ).not.toHaveAttribute("open", "");
  await expect(tasksPage.locator(".task-approval-card")).toHaveCount(0);
  await expect(tasksPage.locator(".task-follow-up-form")).toBeVisible();
  await expect(tasksPage.locator(".task-conversation-scroll")).toHaveCSS("overflow-y", "auto");
  await expect(tasksPage).not.toContainText("assistant message");
  await expect(tasksPage).not.toContainText("user message");
  await expect(tasksPage).not.toContainText("turn started");

  const taskDetailsButton = tasksPage.getByRole("button", { name: /Task details/ });
  await expect(taskDetailsButton).toBeVisible();
  await expect(taskDetailsButton).toHaveAttribute("title", "Status: idle");
  await taskDetailsButton.click();
  const taskDetailsPopover = tasksPage.locator(".task-detail-popover");
  await expect(taskDetailsPopover).toBeVisible();
  await expect(taskDetailsPopover).toContainText("idle");
  await expect(
    taskDetailsPopover.locator('[data-task-info-field="thread"]'),
  ).toHaveText(taskId);
  const location = taskDetailsPopover.locator('[data-task-info-field="location"]');
  await expect(location.locator(".task-detail-location-repository")).toHaveText(
    contextPath.split("/").at(-1),
  );
  await expect(location.locator(".task-detail-location-branch")).toHaveText("main");
  await expect(
    taskDetailsPopover.locator('[data-task-info-path="path"] .task-detail-path-value'),
  ).toHaveText(contextPath);

  if (testInfo.project.name !== "phone") {
    const metadataLayout = await taskDetailsPopover.evaluate((popover) => {
      const lineCount = (element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set(
          [...range.getClientRects()]
            .filter(({ width, height }) => width > 0 && height > 0)
            .map(({ top }) => Math.round(top)),
        ).size;
      };
      const rootFontSize = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      return {
        expectedWidth: Math.min(28 * rootFontSize, innerWidth - 1.5 * rootFontSize),
        threadLines: lineCount(popover.querySelector('[data-task-info-field="thread"]')),
        locationLines: lineCount(popover.querySelector(".task-detail-location-parts")),
        width: popover.getBoundingClientRect().width,
      };
    });
    expect(Math.abs(metadataLayout.width - metadataLayout.expectedWidth)).toBeLessThan(1);
    expect(metadataLayout.threadLines).toBe(1);
    expect(metadataLayout.locationLines).toBe(1);
  }

  const [taskDetailsButtonBox, taskDetailsPopoverBox] = await Promise.all([
    taskDetailsButton.boundingBox(),
    taskDetailsPopover.boundingBox(),
  ]);
  expect(taskDetailsButtonBox).not.toBeNull();
  expect(taskDetailsPopoverBox).not.toBeNull();
  expect(taskDetailsPopoverBox.x).toBeGreaterThanOrEqual(7);
  expect(
    taskDetailsPopoverBox.x + taskDetailsPopoverBox.width,
  ).toBeLessThanOrEqual(page.viewportSize().width - 7);
  expect(taskDetailsPopoverBox.y).toBeGreaterThanOrEqual(
    taskDetailsButtonBox.y + taskDetailsButtonBox.height + 4,
  );
  expect(taskDetailsButtonBox.x + taskDetailsButtonBox.width / 2).toBeGreaterThanOrEqual(
    taskDetailsPopoverBox.x - 1,
  );
  expect(taskDetailsButtonBox.x + taskDetailsButtonBox.width / 2).toBeLessThanOrEqual(
    taskDetailsPopoverBox.x + taskDetailsPopoverBox.width + 1,
  );

  const detailActionGeometry = await tasksPage
    .locator(
      ".detail-layout-actions > caffold-task-detail-git > .task-git-button, .task-detail-info-button",
    )
    .evaluateAll((controls) =>
      controls.map((control) => {
        const icon = control.querySelector(
          "svg, img, .task-git-icon",
        );
        const chip = control.querySelector(".task-status-chip");
        const controlBox = control.getBoundingClientRect();
        const iconBox = icon.getBoundingClientRect();
        const chipBox = chip?.getBoundingClientRect();
        return {
          label:
            control.getAttribute("aria-label") ||
            control.getAttribute("title") ||
            control.className,
          iconOnly:
            control.matches(
              ".task-git-button, .task-detail-info-button",
            ) ||
            control.classList.contains("task-icon-button"),
          iconWidth: iconBox.width,
          iconHeight: iconBox.height,
          centerDeltaX: Math.abs(
            controlBox.left + controlBox.width / 2 -
              (iconBox.left + iconBox.width / 2),
          ),
          centerDeltaY: Math.abs(
            controlBox.top + controlBox.height / 2 -
              (iconBox.top + iconBox.height / 2),
          ),
          width: controlBox.width,
          height: controlBox.height,
          controlTop: controlBox.top,
          iconTop: iconBox.top,
          chipTop: chipBox?.top ?? null,
          chipHeight: chipBox?.height ?? null,
        };
      }),
    );
  expect(detailActionGeometry).toHaveLength(2);
  for (const geometry of detailActionGeometry) {
    expect(geometry.iconWidth).toBeCloseTo(geometry.iconHeight, 1);
    if (geometry.iconOnly) {
      expect(geometry.centerDeltaX).toBeLessThanOrEqual(0.5);
    }
    expect(
      geometry.centerDeltaY,
      `${geometry.label} icon must stay vertically centered: ${JSON.stringify(geometry)}`,
    ).toBeLessThanOrEqual(0.5);
  }
  expect(new Set(detailActionGeometry.map(({ iconWidth }) => iconWidth)).size).toBe(1);

  // The header's parts sit in the Detail layout's root and in the roots of the
  // controls that draw them.
  const detailLayout = page.locator("caffold-detail-layout");
  const contextualControlGeometry = await page.evaluate(([
    modeSwitch,
    actionControls,
    touchControls,
  ]) => {
    const controls = [modeSwitch, ...actionControls];
    const modeButtons = [...modeSwitch.shadowRoot.querySelectorAll("button")];
    const expandedTouchControls = touchControls.filter(
      (control) => !control.matches(":disabled"),
    );
    return {
      visualHeights: controls.map((control) => {
        const bounds = control.getBoundingClientRect();
        if (control === modeSwitch) {
          return bounds.height;
        }
        const visual = getComputedStyle(control, "::before");
        const top = Number.parseFloat(visual.top) || 0;
        const bottom = Number.parseFloat(visual.bottom) || 0;
        return Math.min(bounds.height, bounds.height - top - bottom);
      }),
      modeButtonHeights: modeButtons.map(
        (control) => control.getBoundingClientRect().height,
      ),
      selectedInset: (() => {
        const selected = modeSwitch.shadowRoot.querySelector('button[aria-pressed="true"] > span');
        const group = modeSwitch.getBoundingClientRect();
        const visual = selected.getBoundingClientRect();
        return {
          bottom: group.bottom - visual.bottom,
          top: visual.top - group.top,
        };
      })(),
      expandedTouchHits: expandedTouchControls.map((control) => {
        const bounds = control.getBoundingClientRect();
        const hitEdgeY = bounds.height >= 39 ? bounds.top + 1 : bounds.top - 3;
        const hit = control.getRootNode().elementFromPoint(
          bounds.left + bounds.width / 2,
          hitEdgeY,
        );
        return {
          label:
            control.getAttribute("aria-label") ||
            control.getAttribute("title") ||
            control.className,
          hit: hit === control || control.contains(hit),
          hitLabel:
            hit?.getAttribute?.("aria-label") ||
            hit?.getAttribute?.("title") ||
            hit?.className ||
            hit?.tagName ||
            null,
        };
      }),
    };
  }, [
    await detailLayout
      .locator("caffold-segmented-control[data-detail-view-switch]")
      .elementHandle(),
    await detailLayout
      .locator(
        ".detail-layout-actions > button, .detail-layout-actions > details > summary, .task-detail-info-button",
      )
      .elementHandles(),
    await detailLayout
      .locator(
        ".task-detail-actions > button, .task-detail-actions > details > summary, .task-detail-info-button",
      )
      .elementHandles(),
  ]);
  expect(
    Math.max(...contextualControlGeometry.visualHeights) -
      Math.min(...contextualControlGeometry.visualHeights),
  ).toBeLessThanOrEqual(1);
  expect(contextualControlGeometry.selectedInset.top).toBeGreaterThanOrEqual(0);
  expect(contextualControlGeometry.selectedInset.bottom).toBeGreaterThanOrEqual(0);
  expect(contextualControlGeometry.selectedInset.top).toBeLessThanOrEqual(2);
  expect(contextualControlGeometry.selectedInset.bottom).toBeLessThanOrEqual(2);
  if (testInfo.project.name !== "desktop") {
    expect(Math.max(...contextualControlGeometry.visualHeights)).toBeLessThanOrEqual(34);
    expect(Math.min(...contextualControlGeometry.modeButtonHeights)).toBeGreaterThanOrEqual(40);
    expect(
      contextualControlGeometry.expandedTouchHits.every(({ hit }) => hit),
      JSON.stringify(contextualControlGeometry.expandedTouchHits),
    ).toBe(true);
  }

  const workspaceHeaderMetrics = await tasksPage.evaluate((element, [
    [summary, heading, actions, title],
    actionControls,
    close,
  ]) => {
    const summaryBounds = summary.getBoundingClientRect();
    const headingBounds = heading.getBoundingClientRect();
    const actionBounds = actions.getBoundingClientRect();
    const closeBounds = close.getBoundingClientRect();
    const titleBounds = title.getBoundingClientRect();
    return {
      appHeaderCount: element.shadowRoot.querySelectorAll(".tasks-header").length,
      closeSize: closeBounds.width,
      closeTitleCenterDelta: Math.abs(
        closeBounds.top + closeBounds.height / 2 -
          (titleBounds.top + titleBounds.height / 2),
      ),
      closeVisible:
        getComputedStyle(close).display !== "none" &&
        close.getBoundingClientRect().width > 0,
      overflow: element.scrollWidth > element.clientWidth,
      actionHeight: actionBounds.height,
      actionChildren: actionControls.map((control) => ({
        className: control.className,
        height: control.getBoundingClientRect().height,
      })),
      paddingBlock: getComputedStyle(summary).paddingBlock,
      sameRow:
        Math.abs(
          headingBounds.top + headingBounds.height / 2 -
            (actionBounds.top + actionBounds.height / 2),
        ) <= 1,
      summaryHeight: summaryBounds.height,
      summaryTop: Math.round(summaryBounds.top),
      surfaceTop: Math.round(element.getBoundingClientRect().top),
    };
  }, [
    await elementHandles(detailLayout, [
      ".task-detail-summary",
      ".task-detail-heading",
      ".detail-layout-actions",
      ".task-detail-heading h2",
    ]),
    await detailLayout
      .locator(".detail-layout-actions > *, .task-detail-info-button")
      .elementHandles(),
    await page.locator(".task-workspace-back").elementHandle(),
  ]);
  expect(workspaceHeaderMetrics.appHeaderCount).toBe(0);
  expect(workspaceHeaderMetrics.summaryTop).toBe(workspaceHeaderMetrics.surfaceTop);
  expect(workspaceHeaderMetrics.overflow).toBe(false);
  if (testInfo.project.name !== "phone") {
    const navigatorClearance = await page
      .locator("caffold-task-workspace")
      .evaluate((element, summaryElement) => {
        // The header is the navigator's, drawn in its root.
        const navigator = element.shadowRoot.querySelector("caffold-task-navigator").shadowRoot;
        const listTitle = navigator
          .querySelector(".task-list-primary-header .task-list-title")
          .getBoundingClientRect();
        const sectionHeader = navigator
          .querySelector(".task-list-primary-header")
          .getBoundingClientRect();
        const firstAction = navigator
          .querySelector(".task-list-primary-header caffold-conversation-switcher-button")
          .getBoundingClientRect();
        const summary = summaryElement.getBoundingClientRect();
        return {
          headerBottomDelta: Math.abs(sectionHeader.bottom - summary.bottom),
          titleLeftInset: listTitle.left - sectionHeader.left,
          titleActionGap: firstAction.left - listTitle.right,
        };
      }, await detailLayout.locator(".task-detail-summary").elementHandle());
    expect(workspaceHeaderMetrics.closeVisible).toBe(false);
    expect(navigatorClearance.titleLeftInset).toBeGreaterThanOrEqual(0);
    expect(navigatorClearance.titleActionGap).toBeGreaterThanOrEqual(0);
    expect(
      navigatorClearance.headerBottomDelta,
      JSON.stringify({ navigatorClearance, workspaceHeaderMetrics }),
    ).toBeLessThanOrEqual(1);
  } else {
    expect(workspaceHeaderMetrics.closeVisible).toBe(true);
    expect(workspaceHeaderMetrics.closeSize).toBeGreaterThanOrEqual(40);
    expect(workspaceHeaderMetrics.closeTitleCenterDelta).toBeLessThanOrEqual(2);
  }
  if (testInfo.project.name === "phone") {
    expect(workspaceHeaderMetrics.sameRow).toBe(false);
    expect(workspaceHeaderMetrics.summaryHeight).toBeLessThanOrEqual(112);
    await stabilizeDynamicText(page);
    await captureReviewScreenshot(page, testInfo, "tasks-mobile-header-details");
  } else {
    expect(workspaceHeaderMetrics.sameRow).toBe(true);
    expect(workspaceHeaderMetrics.summaryHeight).toBeLessThanOrEqual(64);
  }

  if (testInfo.project.name === "foldable") {
    await page.setViewportSize({ width: 800, height: 1100 });
    const compactFoldableHeader = await page.evaluate(([summary, headingElement, actionsElement, close]) => {
      const heading = headingElement.getBoundingClientRect();
      const actions = actionsElement.getBoundingClientRect();
      return {
        closeVisible: getComputedStyle(close).display !== "none",
        sameRow:
          Math.abs(
            heading.top + heading.height / 2 -
              (actions.top + actions.height / 2),
          ) <= 1,
        summaryHeight: summary.getBoundingClientRect().height,
      };
    }, [
      ...(await elementHandles(detailLayout, [
        ".task-detail-summary",
        ".task-detail-heading",
        ".detail-layout-actions",
      ])),
      await page.locator(".task-workspace-back").elementHandle(),
    ]);
    expect(compactFoldableHeader.closeVisible).toBe(true);
    expect(compactFoldableHeader.sameRow).toBe(true);
    expect(compactFoldableHeader.summaryHeight).toBeLessThanOrEqual(64);
  }

  await taskDetailsButton.click();
  await expect(taskDetailsPopover).toBeHidden();
  await stabilizeDynamicText(page);
  if (testInfo.project.name === "foldable") {
    await captureReviewScreenshot(page, testInfo, "tasks-foldable-compact-header");
  }
  await captureReviewScreenshot(page, testInfo, "tasks-conversation");
});

test("shows the turn's time on an answer the provider did not time", { tag: "@server-steady" }, async ({
  page,
}) => {
  // Codex times items while it reports them live and stops timing them in the
  // history it returns afterwards, so a reread conversation has an untimed
  // answer inside a turn that kept its own completion time.
  const scenario = await installTaskLoopFixture(page, {
    taskId: "thread_answer_turn_time",
  });
  await scenario.seedCompletedTask();
  scenario.events = scenario.events.map((event) =>
    event.id === "event_12"
      ? { ...event, observedMs: Date.UTC(2026, 8, 8, 4, 20) }
      : event,
  );
  await page.goto(`/tasks/${scenario.taskId}`);

  const answer = page.locator(
    "li.task-assistant-message caffold-assistant-message",
  );

  await expect(
    answer.locator(".task-assistant-message-header time"),
  ).not.toBeEmpty();
});

// Sends one agent message to an opened Task as its text grows, the way a
// streamed answer arrives.
async function streamAgentMessage(page, taskId) {
  let revision = 1;
  const write = async (text) => {
    revision += 1;
    await page.evaluate(({ taskId, revision, text }) => {
      const source = window.__caffoldMockEventSources.find((candidate) =>
        candidate.url.includes(`/api/tasks/${taskId}/stream`),
      );
      source.emit("task-event", {
        taskId,
        revision,
        eventRevision: revision,
        event: {
          id: "event_growing_markdown",
          taskId,
          type: "assistant_message",
          summary: "Live assistant response",
          payload: { phase: "final", text },
          position: { anchorMs: Date.now(), index: 0 },
        },
      });
    }, { taskId, revision, text });
  };
  return { write };
}

// Opens a finished Task whose Markdown has drawn, and returns the Markdown of
// the message streamAgentMessage writes, which starts "Growing answer".
async function openTaskForStreaming(page, taskId) {
  const scenario = await installTaskLoopFixture(page, { taskId });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${taskId}`);
  await expect(
    page.locator('.task-assistant-message caffold-markdown').first(),
  ).toHaveAttribute("data-render-state", "markdown");
  const message = page
    .locator("li.task-assistant-message")
    .filter({ hasText: "Growing answer" });
  return message.locator("caffold-markdown");
}

test("keeps resolved web preview links as a streamed paragraph grows", { tag: "@server-changes" }, async ({ page }) => {
  const taskId = "thread_growing_web_preview";
  const markdown = await openTaskForStreaming(page, taskId);
  const { write } = await streamAgentMessage(page, taskId);
  const row = { previewId: "draft", title: "Draft", description: "", url: "http://localhost:5241/draft/" };
  const groups = [{ kind: "task", id: taskId, name: "Planner", items: [row] }];
  let reads = 0;
  await page.route("**/api/previews", (route) => {
    reads++;
    return route.fulfill({ json: { groups } });
  });

  const start = "Growing answer [Draft](/previews/draft/) and [Detail](/previews/draft/day.html)";
  await write(start);
  const link = markdown.getByRole("link", { name: "Draft" });
  await expect(link).toHaveAttribute("href", row.url);
  const original = await link.elementHandle();
  await write(start + " are ready.");
  await expect(markdown).toContainText("are ready.");
  await expect(markdown.getByRole("link", { name: "Detail" })).toHaveAttribute("href", row.url + "day.html");
  expect(await link.evaluate((current, first) => current === first, original)).toBe(true);
  expect(reads).toBe(1);
});

test("missing and unavailable web previews explain the problem beside each label", { tag: "@server-changes" }, async ({ page }) => {
  const taskId = "thread_unavailable_web_preview";
  const markdown = await openTaskForStreaming(page, taskId);
  const { write } = await streamAgentMessage(page, taskId);
  const row = { previewId: "week", title: "Week", description: "", url: null };
  const groups = [{ kind: "task", id: taskId, name: "Planner", items: [row] }];
  await page.route("**/api/previews", (route) => route.fulfill({ json: { groups } }));
  await write("Growing answer [Deleted](/previews/gone/) and [Week](/previews/week/)");

  await expect(markdown).toContainText("Deleted (Web preview not found. Check the link.)");
  await expect(markdown).toContainText("Week (Link unavailable. Check the server and remote access.)");
  await expect(markdown.getByRole("link")).toHaveCount(0);
  await setPageDisplayLocale(page, "ko");
  await expect(markdown).toContainText("웹 프리뷰를 찾을 수 없습니다.");
  await expect(markdown).toContainText("링크를 사용할 수 없습니다.");
});

test("a failed web preview request leaves the answer readable", { tag: "@server-steady" }, async ({ page }) => {
  const fixture = await installTaskLoopFixture(page, {
    completedAssistantResponse: "[Week](/previews/week/) and [Notes](/notes)",
  });
  await fixture.seedCompletedTask();
  await page.route("**/api/previews", (route) => route.fulfill({ status: 503 }));
  await page.goto(`/tasks/${fixture.taskId}`);
  const markdown = page.locator(".task-assistant-message caffold-markdown").first();
  await expect(markdown).toContainText("Week (Could not load web previews.)");
  await expect(markdown.getByRole("link", { name: "Notes" })).toHaveAttribute("href", "/notes");
});

test("a hidden conversation releases its web preview read and resolves the link again on return", { tag: "@server-changes" }, async ({ page }) => {
  const fixture = await installTaskLoopFixture(page, {
    completedAssistantResponse: "[Week](/previews/week/)",
  });
  await fixture.seedCompletedTask();
  fixture.events = fixture.events.filter((event) => event.id !== "event_11_duplicate");
  const held = Promise.withResolvers();
  const started = page.waitForRequest("**/api/previews");
  const stopped = page.waitForEvent("requestfailed", (request) => request.url().endsWith("/api/previews"));
  await page.route("**/api/previews", async (route) => {
    await held.promise;
    await route.abort().catch(() => {});
  }, { times: 1 });
  try {
    await page.goto(`/tasks/${fixture.taskId}`);
    await started;
    const label = page.locator(".task-assistant-message a", { hasText: "Week" });
    await expect(label).toBeVisible();
    await expect(label).not.toHaveAttribute("href");

    const tasksPage = page.locator("caffold-tasks-page");
    await tasksPage.evaluate((tasks) => tasks.prepareRoute({ kind: "tasks", new: true }));
    await stopped;
    held.resolve();

    const row = { previewId: "week", title: "Week", description: "", url: "http://localhost:5241/week/" };
    const groups = [{ kind: "task", id: fixture.taskId, name: "Planner", items: [row] }];
    await page.route("**/api/previews", (route) => route.fulfill({ json: { groups } }));
    await tasksPage.evaluate((tasks, taskId) => {
      tasks.prepareRoute({ kind: "tasks", taskId }, { preserveLoadedTask: true });
    }, fixture.taskId);
    await expect(label).toHaveAttribute("href", row.url);
  } finally {
    held.resolve();
  }
});

test("keeps the same picture and request as a streamed paragraph grows", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  const taskId = "thread_growing_markdown_image";
  const markdown = await openTaskForStreaming(page, taskId);
  const { write } = await streamAgentMessage(page, taskId);
  const requests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/image") requests.push(url.searchParams.get("path"));
  });

  const start = "Growing answer ![First](../preview-image.svg) ![Missing](unavailable.png) and";
  await write(start);
  const image = markdown.getByRole("img", { name: "First" });
  await expect(image).toBeVisible();
  await expect(markdown).toContainText("[Image: Missing]");

  const drawn = await image.elementHandle();
  await markdown.locator("p").evaluate((paragraph) => {
    const text = paragraph.firstChild;
    getSelection().setBaseAndExtent(text, 0, text, 7);
  });
  await write(start + " more text");
  await expect(markdown).toContainText("more text");
  await write(start + " more text.\n\nAnother paragraph.");
  await expect(markdown).toContainText("Another paragraph.");
  expect(await image.evaluate((current, first) => current === first, drawn)).toBe(true);
  expect(await page.evaluate(() => getSelection().toString())).toBe("Growing");
  await expect(markdown).toContainText("[Image: Missing]");
  expect(requests.sort()).toEqual(["preview-image.svg", "src/unavailable.png"]);
});

test("updates Markdown image labels and descriptions in place when the language changes", { tag: "@server-changes" }, async ({ page }) => {
  let displayLocale = "en";
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale },
  }));
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse: "![](../preview-image.svg) ![Draft](https://example.invalid/image.png)",
  });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);
  const markdown = page.locator(".task-assistant-message caffold-markdown");
  const button = markdown.getByRole("button");
  await expect(button).toHaveAccessibleName("Preview preview-image.svg");
  await expect(markdown).toContainText("[Image: Draft]");

  const original = await button.elementHandle();
  displayLocale = "ko";
  await page.evaluate(() => {
    const gateway = window.__caffoldMockLiveEventSources.find((source) => source.readyState === 1);
    gateway.emit("display-locale-changed", {});
  });
  await expect(button).toHaveAccessibleName("preview-image.svg 미리보기");
  await expect(markdown).toContainText("[이미지: Draft]");
  expect(await button.evaluate((current, previous) => current === previous, original)).toBe(true);
});

test("stops pending pictures while the conversation is hidden and resumes them on return", { tag: "@server-changes" }, async ({ page }) => {
  const fixture = await installTaskLoopFixture(page, {
    completedAssistantResponse: "![Ready](../preview-image.svg) ![Pending](pending.svg)",
  });
  await fixture.seedCompletedTask();
  const pending = (url) => url.pathname === "/api/image" && url.searchParams.get("path") === "src/pending.svg";
  const held = Promise.withResolvers();
  const started = Promise.withResolvers();
  const stopped = page.waitForEvent("requestfailed", (request) => pending(new URL(request.url())));
  await page.route(pending, async (route) => {
    started.resolve();
    await held.promise;
    await route.abort().catch(() => {});
  }, { times: 1 });
  try {
    await page.goto(`/tasks/${fixture.taskId}`);
    const picture = page.locator('.task-assistant-message img[alt="Ready"]');
    await expect(picture).toBeVisible();
    const source = await picture.getAttribute("src");
    await started.promise;

    const tasksPage = page.locator("caffold-tasks-page");
    await tasksPage.evaluate((tasks) => tasks.prepareRoute({ kind: "tasks", new: true }));
    await expect(picture).toBeHidden();
    await stopped;

    held.resolve();
    await page.route(pending, (route) => route.fulfill({
      contentType: "image/svg+xml",
      path: repositoryPath("frontend/tests/e2e/fixtures/home/preview-image.svg"),
    }));
    await tasksPage.evaluate((tasks, taskId) => {
      tasks.prepareRoute({ kind: "tasks", taskId }, { preserveLoadedTask: true });
    }, fixture.taskId);
    await expect(page.locator('.task-assistant-message img[alt="Pending"]')).toBeVisible();
    await expect(picture).toHaveAttribute("src", source);
  } finally {
    held.resolve();
  }
});

test("releases a Markdown image when its Task leaves during a read", { tag: "@server-changes" }, async ({ page }) => {
  const fixture = await installTaskLoopFixture(page, {
    completedAssistantResponse: "![Held](../preview-image.svg)",
  });
  await fixture.seedCompletedTask();
  const pending = Promise.withResolvers();
  const hold = Promise.withResolvers();
  const aborted = page.waitForEvent("requestfailed", (request) =>
    new URL(request.url()).pathname === "/api/image",
  );
  await page.route("**/api/image?*", async (route) => {
    pending.resolve();
    await hold.promise;
    await route.fallback().catch(() => {});
  });
  try {
    await page.goto(`/tasks/${fixture.taskId}`);
    await pending.promise;
    const picture = page.locator('.task-assistant-message img[alt="Held"]');
    const original = await picture.elementHandle();

    await page.locator("caffold-tasks-page").evaluate((tasks) => {
      tasks.prepareRoute({ kind: "tasks", taskId: "thread_after_held_image" });
    });
    await expect(picture).toHaveCount(0);
    await aborted;
    hold.resolve();
    expect(await original.evaluate((image) => image.hasAttribute("src"))).toBe(false);
  } finally {
    hold.resolve();
  }
});

test("keeps the blocks an agent message has finished while the rest is still written", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_growing_markdown_blocks";
  const markdown = await openTaskForStreaming(page, taskId);
  const { write } = await streamAgentMessage(page, taskId);
  const finished = [
    "Growing answer with [a kept link](https://example.com/kept).",
    "",
    "```rust",
    "fn kept() {}",
    "```",
    "",
  ].join("\n");
  await write(`${finished}Still being writ`);
  await expect(markdown).toContainText("Still being writ");
  const drawnFirst = await markdown.evaluate((element) => {
    const body = element.shadowRoot.querySelector(".markdown-body");
    window.__growingMarkdownNodes = {
      paragraph: body.querySelector("p"),
      link: body.querySelector("a"),
      codeBlock: body.querySelector("caffold-code-block"),
    };
    return Object.values(window.__growingMarkdownNodes).every(Boolean);
  });
  expect(drawnFirst).toBe(true);

  await write(`${finished}Still being written.`);
  await expect(markdown).toContainText("Still being written.");
  const table = "\n\n| Kept | Drawn |\n| --- | --- |\n| yes | once |";
  await write(`${finished}Still being written.${table}`);
  await expect(markdown.locator("table")).toContainText("once");

  expect(await markdown.evaluate((element) => {
    const body = element.shadowRoot.querySelector(".markdown-body");
    const nodes = window.__growingMarkdownNodes;
    return {
      paragraph: body.querySelector("p") === nodes.paragraph,
      link: body.querySelector("a") === nodes.link,
      codeBlock: body.querySelector("caffold-code-block") === nodes.codeBlock,
    };
  })).toEqual({ paragraph: true, link: true, codeBlock: true });

  // What was drawn piece by piece is what the whole text draws at once, apart
  // from the pieces added text arrives in and the line breaks between blocks.
  expect(await markdown.evaluate(async (element, text) => {
    const whole = document.createElement("caffold-markdown");
    whole.setAttribute("task-id", element.getAttribute("task-id"));
    whole.setAttribute("code-block-controls", "");
    whole.markdown = text;
    document.body.append(whole);
    await whole.updateComplete;
    const html = (markdown) => {
      const body = markdown.shadowRoot
        .querySelector(".markdown-body")
        .cloneNode(true);
      for (const piece of body.querySelectorAll("span[data-piece]")) {
        piece.replaceWith(...piece.childNodes);
      }
      for (const node of body.querySelectorAll("[data-arriving]")) {
        node.removeAttribute("data-arriving");
      }
      body.normalize();
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      const breaks = [];
      while (walker.nextNode()) {
        const { data } = walker.currentNode;
        if (!data.trim() && data.includes("\n")) {
          breaks.push(walker.currentNode);
        }
      }
      for (const node of breaks) {
        node.remove();
      }
      return body.innerHTML;
    };
    const same = html(whole) === html(element);
    whole.remove();
    return same;
  }, `${finished}Still being written.${table}`)).toBe(true);
});

// Records each element a stream marks as fading in, as Markdown marks it:
// whether it holds added text, the animation it runs, and whether it is code.
async function recordArrivals(markdown) {
  await markdown.evaluate((element) => {
    window.__arrivals = [];
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) {
            continue;
          }
          for (const arriving of [node, ...node.querySelectorAll("[data-arriving]")]) {
            if (!arriving.hasAttribute("data-arriving")) {
              continue;
            }
            window.__arrivals.push({
              name: arriving.localName,
              piece: arriving.hasAttribute("data-piece"),
              text: arriving.textContent,
              animation: getComputedStyle(arriving).animationName,
              code: Boolean(
                arriving.closest("pre, caffold-code-block")
                  || arriving.querySelector("pre, caffold-code-block"),
              ),
            });
          }
        }
      }
    }).observe(element.shadowRoot, { childList: true, subtree: true });
  });
  return () => markdown.evaluate(() => window.__arrivals);
}

test("keeps writing into the paragraph an agent message is still writing", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_growing_markdown_paragraph";
  const markdown = await openTaskForStreaming(page, taskId);
  const { write } = await streamAgentMessage(page, taskId);
  const start = "Growing answer: the first words of a paragraph";
  await write(start);
  await expect(markdown).toContainText(start);
  await markdown.evaluate((element) => {
    const paragraph = element.shadowRoot.querySelector(".markdown-body > p");
    const text = paragraph.firstChild;
    getSelection().setBaseAndExtent(text, 0, text, 7);
    window.__growingParagraph = paragraph;
  });
  const arrivals = await recordArrivals(markdown);

  await write(`${start} keep coming, and **more** of them arrive.`);
  await expect(markdown).toContainText("keep coming, and more of them arrive.");
  expect(await markdown.evaluate((element) => {
    const paragraph = element.shadowRoot.querySelector(".markdown-body > p");
    return {
      sameParagraph: paragraph === window.__growingParagraph,
      selection: getSelection().toString(),
    };
  })).toEqual({ sameParagraph: true, selection: "Growing" });
  // Only the added text fades in, each piece in a span of its own.
  const arrived = await arrivals();
  expect(arrived.length).toBeGreaterThan(0);
  expect(arrived.map(({ text }) => text).join("")).toBe(
    " keep coming, and more of them arrive.",
  );
  expect(new Set(arrived.map(({ animation }) => animation))).toEqual(
    new Set(["markdown-arriving"]),
  );
  // The mark comes off once the fade ends.
  await expect
    .poll(() =>
      markdown.evaluate(
        (element) => element.shadowRoot.querySelectorAll("[data-arriving]").length,
      ),
    )
    .toBe(0);
  await expect(markdown.locator("strong")).toHaveText("more");
});

test("grows a table an agent message is still writing in place", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_growing_markdown_table";
  const markdown = await openTaskForStreaming(page, taskId);
  const { write } = await streamAgentMessage(page, taskId);
  const header = "Growing answer table:\n\n| Name | Note |\n| --- | --- |\n";
  await write(`${header}| first | starts`);
  const table = markdown.locator("table");
  await expect(table).toContainText("starts");
  await table.evaluate((element) => {
    window.__growingTable = element;
    window.__growingFirstRow = element.querySelector("tbody tr");
  });
  const arrivals = await recordArrivals(markdown);

  await write(`${header}| first | starts and grows |\n| second | arrives`);
  await expect(table).toContainText("arrives");
  expect(await table.evaluate((element) => ({
    sameTable: element === window.__growingTable,
    sameFirstRow: element.querySelector("tbody tr") === window.__growingFirstRow,
    rows: [...element.querySelectorAll("tbody tr")].map((row) =>
      [...row.cells].map((cell) => cell.textContent),
    ),
  }))).toEqual({
    sameTable: true,
    sameFirstRow: true,
    rows: [
      ["first", "starts and grows"],
      ["second", "arrives"],
    ],
  });
  // The text added to the first row and the second row fade in.
  expect(
    (await arrivals()).map(({ name, text }) => [name, text.replaceAll("\n", "")]),
  ).toEqual([
    ["span", " and grows"],
    ["tr", "secondarrives"],
  ]);
});

test("keeps code and finished messages from fading", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_growing_markdown_code";
  const markdown = await openTaskForStreaming(page, taskId);
  // A finished message is drawn whole, without fading.
  expect(await page
    .locator(".task-assistant-message caffold-markdown")
    .first()
    .evaluate((element) => element.shadowRoot.querySelectorAll("[data-piece], [data-arriving]").length),
  ).toBe(0);

  const { write } = await streamAgentMessage(page, taskId);
  const intro = "Growing answer with code:\n\n";
  await write(intro);
  await expect(markdown).toContainText("Growing answer with code:");
  const arrivals = await recordArrivals(markdown);
  await write(`${intro}\`\`\`rust\nfn one() {}\n`);
  await expect(markdown.locator("caffold-code-block pre code")).toHaveText("fn one() {}\n");
  await write(`${intro}\`\`\`rust\nfn one() {}\nfn two() {}\n\`\`\`\n\nAfter the code.`);
  await expect(markdown).toContainText("After the code.");
  const arrived = await arrivals();
  expect(arrived.filter(({ code }) => code)).toEqual([]);
  expect(arrived.map(({ text }) => text)).toEqual(["After the code."]);
});

test("draws arriving text without motion when motion is reduced", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const taskId = "thread_growing_markdown_reduced_motion";
  const markdown = await openTaskForStreaming(page, taskId);
  const { write } = await streamAgentMessage(page, taskId);
  await write("Growing answer that keeps");
  await expect(markdown).toContainText("Growing answer that keeps");
  const arrivals = await recordArrivals(markdown);
  await write("Growing answer that keeps going.");
  await expect(markdown).toContainText("keeps going.");
  expect(await arrivals()).toEqual([
    {
      name: "span",
      piece: true,
      text: " going.",
      animation: "none",
      code: false,
    },
  ]);
});

test("keeps writing into the same code block while its fence is open", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_growing_markdown_fence";
  const markdown = await openTaskForStreaming(page, taskId);
  const { write } = await streamAgentMessage(page, taskId);
  const opening = "Growing answer with code:\n\n```rust\nfn one() {}\n";
  await write(opening);
  const codeBlock = markdown.locator("caffold-code-block");
  await expect(codeBlock).toHaveCount(1);
  await expect(codeBlock.locator("pre code")).toHaveText("fn one() {}\n");
  await codeBlock.locator('button[data-code-action="wrap"]').click();
  await expect(codeBlock).toHaveAttribute("data-code-wrap", "on");
  await codeBlock.evaluate((block) => {
    window.__writingCodeBlock = block;
  });

  await write(`${opening}fn two() {}\n`);
  await expect(codeBlock.locator("pre code")).toHaveText("fn one() {}\nfn two() {}\n");
  await write(`${opening}fn two() {}\n\`\`\`\n\nAfter the fence.`);
  await expect(markdown).toContainText("After the fence.");
  await expect(codeBlock).toHaveCount(1);
  await expect(codeBlock.locator("pre code")).toHaveText("fn one() {}\nfn two() {}\n");
  await expect(codeBlock).toHaveAttribute("data-code-wrap", "on");
  expect(await codeBlock.evaluate((block) => block === window.__writingCodeBlock))
    .toBe(true);
});

test("draws a late link definition once it arrives", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_growing_markdown_definition";
  const markdown = await openTaskForStreaming(page, taskId);
  const { write } = await streamAgentMessage(page, taskId);
  const text = "Growing answer: see [the docs][docs] first.\n\nMore follows.";
  await write(text);
  await expect(markdown).toContainText("[the docs][docs]");
  await expect(markdown.getByRole("link", { name: "the docs" })).toHaveCount(0);

  await write(`${text}\n\n[docs]: https://example.com/docs\n`);
  await expect(markdown.getByRole("link", { name: "the docs" })).toHaveAttribute(
    "href",
    "https://example.com/docs",
  );
  await expect(markdown).not.toContainText("[docs]:");
});

test("draws Korean emphasis and the unfinished emphasis that ends a message", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse: [
      "**중요.**다음 문장이에요.",
      "",
      "**`cargo test`**를 실행했어요.",
      "",
      "앞 문단의 *별표 하나는 글자 그대로예요.",
      "",
      "마지막 문단에서 **참고",
    ].join("\n"),
    taskId: "thread_markdown_korean_emphasis",
  });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);
  const markdown = page.locator(".task-assistant-message caffold-markdown");
  await expect(markdown).toHaveAttribute("data-render-state", "markdown");

  await expect(markdown.locator("strong")).toHaveText(["중요.", "cargo test", "참고"]);
  await expect(markdown.locator("strong > code")).toHaveText("cargo test");
  await expect(markdown.locator("em")).toHaveCount(0);
  await expect(markdown).toContainText("앞 문단의 *별표 하나는 글자 그대로예요.");
});

test("passes only the raw HTML Task Markdown keeps", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse: [
      "| 항목 | 설명 |",
      "| --- | --- |",
      "| A | 첫 줄<br>둘째 줄 |",
      "",
      "<script>window.__taskMarkdownScriptRan = true;</script>",
      "",
      "<style>body { display: none; }</style>",
      "",
      '<iframe src="https://example.com/frame"></iframe>',
      "",
      "<center>",
      "가운데 글자",
      "</center>",
      "",
      "<kbd>⌘</kbd>+<kbd>J</kbd>",
      "",
      "<pr-created>https://github.com/owner/repo/pull/7</pr-created>",
      "",
      "[unsafe](javascript:alert(1))",
    ].join("\n"),
    taskId: "thread_markdown_raw_html",
  });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);
  const markdown = page.locator(".task-assistant-message caffold-markdown");
  await expect(markdown).toHaveAttribute("data-render-state", "markdown");

  await expect(markdown.locator("td br")).toHaveCount(1);
  await expect(markdown.locator("script, style, iframe")).toHaveCount(0);
  for (const hidden of ["<script", "__taskMarkdownScriptRan", "<style", "display: none", "<iframe"]) {
    await expect(markdown).not.toContainText(hidden);
  }
  expect(await page.evaluate(() => window.__taskMarkdownScriptRan)).toBeUndefined();
  await expect(markdown).toContainText("가운데 글자");
  await expect(markdown).toContainText("⌘+J");
  await expect(
    markdown.getByRole("link", { name: "https://github.com/owner/repo/pull/7" }),
  ).toHaveAttribute("href", "https://github.com/owner/repo/pull/7");
  await expect(markdown.getByRole("link", { name: "unsafe" })).toHaveCount(0);
  await expect(markdown).toContainText("unsafe");
});

test("shows the loading notice plainly until the Markdown renderer arrives", { tag: "@server-changes" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page, {
    taskId: "thread_markdown_loading_notice",
  });
  let releaseWords;
  const wordsHeld = new Promise((resolve) => {
    releaseWords = resolve;
  });
  await page.route("https://cdn.jsdelivr.net/npm/@pierre/words@**", async (route) => {
    await wordsHeld;
    await route.fallback();
  });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);
  const markdown = page.locator(".task-assistant-message caffold-markdown");
  await expect(markdown).toHaveAttribute("data-render-state", "loading");
  expect(await markdown.evaluate((element) => {
    const style = getComputedStyle(
      element.shadowRoot.querySelector(".markdown-body > .markdown-loading"),
    );
    return {
      backgroundColor: style.backgroundColor,
      borderWidth: style.borderWidth,
      margin: style.margin,
      padding: style.padding,
    };
  })).toEqual({
    backgroundColor: "rgba(0, 0, 0, 0)",
    borderWidth: "0px",
    margin: "0px",
    padding: "0px",
  });

  releaseWords();
  await expect(markdown).toHaveAttribute("data-render-state", "markdown");
  await expect(markdown.locator(".markdown-loading")).toHaveCount(0);
});

test("keeps its end when Markdown replaces the loading notice there", { tag: ["@server-changes", "@webkit"] }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page, {
    taskId: "thread_markdown_replaces_notice_at_end",
  });
  let releaseWords;
  const wordsHeld = new Promise((resolve) => {
    releaseWords = resolve;
  });
  await page.route("https://cdn.jsdelivr.net/npm/@pierre/words@**", async (route) => {
    await wordsHeld;
    await route.fallback();
  });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);
  const scroller = page.locator(".task-conversation-scroll");
  const answer = page.locator(".task-assistant-message caffold-markdown");
  await expect(answer).toHaveAttribute("data-render-state", "loading");
  await expect.poll(() => picturesDrawn(scroller)).toBe(true);
  await expect.poll(() => isScrolledToBottom(scroller)).toBe(true);
  expect(await scroller.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);

  releaseWords();
  await expect(answer).toHaveAttribute("data-render-state", "markdown");
  await expect.poll(() => isScrolledToBottom(scroller)).toBe(true);
});

test("keeps the reader in place when a tall Markdown image arrives in earlier history", { tag: ["@server-changes", "@webkit"] }, async ({ page }, testInfo) => {
  const scenario = await installTaskLoopFixture(page);
  await scenario.seedCompletedTask();
  scenario.events = Array.from({ length: 18 }, (_, index) =>
    scenario.eventRecord(`prompt-${index}`, "user_message", "Prompt", {
      text: `Prompt ${index}. ${"The rest of this prompt. ".repeat(12)}`,
    }, index + 1),
  );
  const hold = Promise.withResolvers();
  const requested = Promise.withResolvers();
  await page.route("**/api/image?*", async (route) => {
    requested.resolve();
    await hold.promise;
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="310" height="1400"><rect width="310" height="1400" fill="#167c5c"/></svg>',
    });
  });
  try {
    await page.goto(`/tasks/${scenario.taskId}`);
    const conversation = page.locator("caffold-conversation");
    const anchor = conversation.locator('[data-event-id="prompt-3"]');
    await anchor.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    const top = () => anchor.evaluate((element) => element.getBoundingClientRect().top);

    const earlier = scenario.eventRecord("earlier", "assistant_message", "Answer", {
      text: "![Tall](tall.svg)",
    }, 0);
    await conversation.evaluate((owner, earlier) => owner.setSnapshot({
      ...owner.snapshot, events: [earlier, ...owner.snapshot.events], updateKind: "prepend",
    }), earlier);
    await requested.promise;
    const before = await top();

    hold.resolve();
    const tall = conversation.getByRole("img", { name: "Tall" });
    await expect(tall).toHaveJSProperty("height", 1400);
    await expect.poll(async () => Math.abs(await top() - before)).toBeLessThanOrEqual(1);
    await tall.scrollIntoViewIfNeeded();
    await captureReviewScreenshot(page, testInfo, "conversation-tall-image");
  } finally {
    hold.resolve();
  }
});

test("keeps the reader's newer position when prepended Markdown finishes", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  const scenario = await installTaskLoopFixture(page, { taskId: "thread_read_during_markdown" });
  await scenario.seedCompletedTask();
  // Keep the delayed block mounted while moving the reading anchor.
  scenario.events = Array.from({ length: 24 }, (_, index) =>
    scenario.eventRecord(`read-${index}`, "user_message", "User prompt", {
      text: `Prompt ${index}. ${"A line in the conversation. ".repeat(12)}`,
    }, index + 1),
  );
  let releaseWords;
  const wordsHeld = new Promise((resolve) => { releaseWords = resolve; });
  await page.route("https://cdn.jsdelivr.net/npm/@pierre/words@**", async (route) => {
    await wordsHeld;
    await route.fallback();
  });
  try {
    await page.goto(`/tasks/${scenario.taskId}`);
    const transcript = page.locator("caffold-conversation");

    const row = (id) => transcript.locator(`.task-event[data-event-id="${id}"]`);

    const readRow = (anchor) => anchor.evaluate((element) => {
      const scroller = element.closest(".task-conversation-scroll");
      scroller.scrollTop += element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 16;
      scroller.dispatchEvent(new Event("scroll"));
      return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    });

    const offset = (anchor) => anchor.evaluate((element) =>
      element.getBoundingClientRect().top - element.closest(".task-conversation-scroll").getBoundingClientRect().top,
    );

    // Measure the original row after its text has laid out, before the prepend.
    await expect(row("read-6")).toBeAttached();
    await page.evaluate(() => document.fonts.ready);
    const firstOffset = await readRow(row("read-6"));
    const older = scenario.eventRecord("older-answer", "assistant_message", "Assistant response", {
      text: Array.from({ length: 24 }, (_, index) => `Paragraph ${index}.`).join("\n\n"),
    });
    await transcript.evaluate((element, event) => element.setSnapshot({
      ...element.snapshot, events: [event, ...element.snapshot.events], updateKind: "prepend",
    }), older);
    const markdown = transcript.locator("caffold-markdown");
    await expect(markdown).toHaveAttribute("data-render-state", "loading");
    expect(Math.abs(await offset(row("read-6")) - firstOffset)).toBeLessThan(1);

    const nextOffset = await readRow(row("read-14"));
    releaseWords();
    await expect(markdown).toHaveAttribute("data-render-state", "markdown");
    await expect.poll(async () => Math.abs(await offset(row("read-14")) - nextOffset)).toBeLessThan(1);
  } finally {
    releaseWords();
  }
});

// Whether the conversation's attached pictures are drawn, so nothing above
// its end grows any more.
function picturesDrawn(scroller) {
  return scroller.evaluate((element) => {
    const pictures = [];
    const collect = (root) => {
      pictures.push(...root.querySelectorAll("img[data-attachment-source]"));
      for (const host of root.querySelectorAll("*")) {
        if (host.shadowRoot) {
          collect(host.shadowRoot);
        }
      }
    };
    collect(element);
    return pictures.length > 0 && pictures.every((picture) => !picture.hidden && picture.complete);
  });
}

test("keeps a visible prompt still when an earlier answer grows and shrinks", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  const scenario = await installTaskLoopFixture(page, { taskId: "thread_earlier_answer" });
  await scenario.seedCompletedTask();
  const original = "Earlier answer. ".repeat(300);
  scenario.events = [
    scenario.eventRecord("earlier", "assistant_message", "Earlier answer", { text: original }, 1),
    scenario.eventRecord("middle", "user_message", "Middle prompt", { text: "Middle paragraph. ".repeat(400) }, 2),
    scenario.eventRecord("later", "user_message", "Latest prompt", { text: "The prompt I am reading." }, 3),
  ];
  await page.goto(`/tasks/${scenario.taskId}`);
  const conversation = page.locator("caffold-conversation");
  await expect(conversation.locator("caffold-markdown")).toHaveAttribute("data-render-state", "markdown");
  const later = conversation.locator('[data-event-id="later"]');
  await expect(later).toBeInViewport();
  await page.evaluate(() => document.fonts.ready);

  const changeEarlier = (text) => later.evaluate(async (row, text) => {
    const owner = row.getRootNode().host;
    const scroll = owner.scroller();
    const before = row.getBoundingClientRect().top;
    const height = scroll.scrollHeight;
    const [earlier, ...following] = owner.snapshot.events;
    owner.setSnapshot({ ...owner.snapshot, updateKind: "live", events: [
      { ...earlier, payload: { ...earlier.payload, text } }, ...following,
    ] });
    await owner.updateComplete;
    await new Promise(requestAnimationFrame);
    return { movement: Math.abs(row.getBoundingClientRect().top - before), growth: scroll.scrollHeight - height, bottom: scroll.scrollTop };
  }, text);

  const longer = await changeEarlier(original.repeat(6));
  expect(longer.growth).toBeGreaterThan(500);
  expect(longer.movement).toBeLessThanOrEqual(1);
  expect(longer.bottom).toBe(0);

  const shorter = await changeEarlier(original);
  expect(shorter.growth).toBeLessThan(-500);
  expect(shorter.movement).toBeLessThanOrEqual(1);
  expect(shorter.bottom).toBe(0);
});

test("keeps an earlier message in place through consecutive live appends", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  const scenario = await installTaskLoopFixture(page, { taskId: "thread_reading_during_appends" });
  await scenario.seedCompletedTask();
  const prompt = (index) => scenario.eventRecord(`prompt-${index}`, "user_message", "Prompt", { text: `Message ${index}` }, index);
  scenario.events = Array.from({ length: 16 }, (_, index) => prompt(index));
  await page.goto(`/tasks/${scenario.taskId}`);
  const reading = page.locator('.task-conversation [data-event-id="prompt-6"]');
  await expect(reading).toBeAttached();
  await page.evaluate(() => document.fonts.ready);
  const subsequent = Array.from({ length: 40 }, (_, index) => prompt(16 + index));

  const movement = await reading.evaluate(async (row, events) => {
    const owner = row.getRootNode().host;
    // Scaled type and spacing give rows fractional CSS-pixel heights.
    owner.conversationList().style.rowGap = "22.25px";
    row.scrollIntoView({ block: "center" });
    await new Promise(requestAnimationFrame);
    const before = row.getBoundingClientRect().top;
    let maximum = 0;
    for (const event of events) {
      owner.setSnapshot({ ...owner.snapshot, events: [...owner.snapshot.events, event], updateKind: "live" });
      await new Promise(requestAnimationFrame);
      maximum = Math.max(maximum, Math.abs(row.getBoundingClientRect().top - before));
    }
    return maximum;
  }, subsequent);
  await expect(reading).toHaveAttribute("aria-setsize", "56");
  expect(await page.locator(".task-conversation > li").count()).toBeLessThan(56);
  await expect(reading).toBeInViewport();
  expect(movement).toBeLessThanOrEqual(1);
});

test("native jumps replace only the rows around the reader without losing loaded history", { tag: ["@all-viewports", "@webkit"] }, async ({ page }) => {
  const scenario = await installTaskLoopFixture(page, { taskId: "thread_window" });
  await scenario.seedCompletedTask();
  const prompts = Array.from({ length: 160 }, (_, index) =>
    scenario.eventRecord(`row-${index}`, "user_message", "Prompt", {
      text: `Message ${index}. ${"Longer text. ".repeat(index % 9)}`,
    }, index + 1),
  );
  scenario.events = prompts;
  await page.goto(`/tasks/${scenario.taskId}`);
  const list = page.locator("ol.task-conversation");
  const scroller = page.locator(".task-conversation-scroll");
  const first = list.locator('[data-event-id="row-0"]');
  const last = list.locator('[data-event-id="row-159"]');
  await expect(last).toBeInViewport();
  await expect(last).toHaveAttribute("aria-setsize", "160");
  await expect(first).toHaveCount(0);
  const requests = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === `/api/tasks/${scenario.taskId}`) requests.push(url.search);
  });
  await scroller.evaluate(element => { element.scrollTop = -element.scrollHeight; });
  await expect(first).toBeInViewport();
  await expect(first).toHaveAttribute("aria-posinset", "1");
  await expect(last).toHaveCount(0);
  await scroller.evaluate(element => { element.scrollTop = 0; });
  await expect(last).toBeInViewport();
  await expect(first).toHaveCount(0);
  await expect(list.locator("[data-arriving-row]")).toHaveCount(0);
  // A focused control stays in the document across a disjoint jump.
  const copy = last.locator("caffold-copy-value button");
  await copy.focus();
  await expect(copy).toBeFocused();
  await scroller.evaluate(element => { element.scrollTop = -element.scrollHeight; });
  await expect(first).toBeInViewport();
  await expect(copy).toBeFocused();
  await copy.blur();
  const selected = await first.locator(".task-user-message-text").evaluate(element => {
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
    window.getSelection().setBaseAndExtent(text, 0, text, text.length);
    return text.data;
  });
  expect(await page.evaluate(() => window.getSelection().toString())).toBe(selected);
  await scroller.evaluate(element => { element.scrollTop = 0; });
  await expect(last).toBeInViewport();
  expect(await page.evaluate(() => window.getSelection().toString())).toBe(selected);
  expect(await list.locator(":scope > li").count()).toBeLessThan(80);
  expect(requests).toEqual([]);
});

test("opens only rows appended to the same history and respects reduced motion", { tag: "@server-changes" }, async ({ page }) => {
  const scenario = await installTaskLoopFixture(page, { taskId: "thread_live_row_arrival" });
  await scenario.seedCompletedTask();
  const message = (id, index) => scenario.eventRecord(id, "user_message", "Prompt", { text: id }, index);
  const first = message("first", 1);
  const second = message("second", 2);
  scenario.events = [first, second];
  await page.goto(`/tasks/${scenario.taskId}`);
  const conversation = page.locator("caffold-conversation");
  await expect(conversation.locator(".task-event").last()).toHaveText(/second/);
  const arrivals = (events) => conversation.evaluate(async (owner, events) => {
    owner.setSnapshot({ ...owner.snapshot, events, updateKind: "live" });
    await owner.updateComplete;
    await new Promise(requestAnimationFrame);
    return [...owner.conversationList().querySelectorAll("[data-arriving-row]")].map((row) => row.dataset.eventId);
  }, events);

  // An earlier prompt is reordered after the old tail in the same update
  // that appends a third prompt. The replaced ordering appears at once.
  const reordered = message("first", 3);
  const third = message("third", 4);
  expect(await arrivals([second, reordered, third])).toEqual([]);
  const fourth = message("fourth", 5);
  expect(await arrivals([second, reordered, third, fourth])).toEqual(["fourth"]);
  await expect(conversation.locator("[data-arriving-row]")).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await arrivals([second, reordered, third, fourth, message("fifth", 6)])).toEqual([]);
});

test("follows the first overflowing streamed answer and its subsequent edits", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  const taskId = "thread_first_overflow";
  const markdown = await openTaskForStreaming(page, taskId);
  const { write } = await streamAgentMessage(page, taskId);
  const scroller = page.locator(".task-conversation-scroll");
  const long = "Growing answer. " + "First overflowing answer. ".repeat(450);
  await write(long);
  await expect(markdown).toContainText("First overflowing answer.");
  expect(await scroller.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(100);
  expect(await isScrolledToBottom(scroller)).toBe(true);
  await write(long + "\n\nAnother paragraph.");
  await expect(markdown).toContainText("Another paragraph.");
  expect(await isScrolledToBottom(scroller)).toBe(true);
  await write(long);
  await expect(markdown).not.toContainText("Another paragraph.");
  expect(await isScrolledToBottom(scroller)).toBe(true);
});

test("narrows its rows by the conversation column's width, not the window's", { tag: "@desktop" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    registryKey: "__narrowRowSources",
    autoOpen: true,
  });
  await mockAgentModels(page);

  const taskId = "thread_narrow_rows";
  const doneTurnId = "turn_done";
  const activeTurnId = "turn_active";
  const now = Date.now() - 60_000;
  const task = {
    id: taskId,
    taskId,
    ...canonicalTaskState("active", {
      turnId: activeTurnId,
      startedAtMs: now + 10_000,
      latestTurnStatus: "inProgress",
    }),
    title: "Narrow rows",
    preview: "Run the tests again",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now + 11_000,
    recencyMs: now + 11_000,
    lastEventSummary: "Running the tests",
  };

  const event = (id, type, anchorMs, turnId, payload = {}) => ({
    id,
    taskId,
    type,
    summary: type,
    payload: { taskId, turnId, ...payload },
    position: { anchorMs, index: 0 },
  });

  const command = (id, anchorMs, turnId) =>
    event(id, "command_execution", anchorMs, turnId, {
      itemId: id,
      command: "cargo test --workspace",
      cwd: "src",
      status: "completed",
      exitCode: 0,
      durationMs: 1_250,
      output: "test result: ok",
    });

  // The finished turn folds its two commands into a group; the running
  // turn's command keeps its own row.
  const detail = {
    revision: 1,
    eventRevision: 1,
    task,
    events: [
      event("done_user", "user_message", now, doneTurnId, {
        text: "Run the tests.",
      }),
      command("done_first", now + 1_000, doneTurnId),
      command("done_second", now + 2_000, doneTurnId),
      event("done_final", "assistant_message", now + 3_000, doneTurnId, {
        itemId: "done_final",
        phase: "final",
        text: "The tests pass.",
      }),
      event("done_marker", "turn_completed", now + 4_000, doneTurnId, {
        status: "completed",
      }),
      event("active_user", "user_message", now + 10_000, activeTurnId, {
        text: "Run the tests again.",
      }),
      command("active_command", now + 11_000, activeTurnId),
    ],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${taskId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: detail }),
  );
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(`/tasks/${taskId}?cwd=src`);
  await emitTaskDetailBootstrap(page, detail);

  const conversation = page.locator("caffold-conversation");
  const workDetails = conversation.locator(
    `.task-turn-work[data-turn-id="${doneTurnId}"] caffold-work-details > details`,
  );
  await workDetails.locator(":scope > summary").click();
  const group = workDetails.locator(
    ".task-work-details-run-group > caffold-run-group > details",
  );
  await group.locator(":scope > summary").click();
  const rowMeta = conversation
    .locator(".task-command > caffold-command")
    .locator(".task-command-summary-meta");
  const groupMeta = group
    .locator(".task-run-group-item caffold-command")
    .first()
    .locator(".task-command-summary-meta");
  const working = conversation.locator("caffold-active-turn");
  await expect(rowMeta).toBeVisible();
  await expect(groupMeta).toBeVisible();
  await expect(working).toBeVisible();

  const rows = async () => ({
    column: await conversation
      .locator(".task-conversation-scroll")
      .evaluate((scroll) => {
        const style = getComputedStyle(scroll);
        return (
          scroll.clientWidth -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight)
        );
      }),
    bubble: await conversation
      .locator("caffold-user-message .task-user-message-content")
      .first()
      .evaluate((content) => getComputedStyle(content).maxWidth),
    rowMeta: await rowMeta.isVisible(),
    groupMeta: await groupMeta.isVisible(),
    workingLines: await working.evaluate((row) => {
      const duration = row.shadowRoot.querySelector(".task-turn-active-duration");
      const state = row.shadowRoot.querySelector(".task-turn-active-state");
      return state.getBoundingClientRect().top >=
        duration.getBoundingClientRect().bottom
        ? 2
        : 1;
    }),
  });

  const wide = await rows();
  expect(wide.column).toBeGreaterThan(840);
  expect(wide).toMatchObject({
    bubble: "min(76%, 700px)",
    rowMeta: true,
    groupMeta: true,
    workingLines: 1,
  });

  // Beside the Task list a 1,100px window leaves a column under 840px.
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect.poll(rows).toMatchObject({
    bubble: "min(92%, 760px)",
    rowMeta: true,
    groupMeta: true,
    workingLines: 1,
  });
  expect((await rows()).column).toBeLessThanOrEqual(840);

  // A 900px window, wider than a phone, leaves a column under 600px, and the
  // rows inside the group change with the rows around it.
  await page.setViewportSize({ width: 900, height: 800 });
  await expect.poll(rows).toMatchObject({
    bubble: "min(92%, 760px)",
    rowMeta: false,
    groupMeta: false,
    workingLines: 2,
  });
  expect((await rows()).column).toBeLessThanOrEqual(600);
});

test("stacks a prompt's pictures one under another at every column width", { tag: "@desktop" }, async ({
  page,
}) => {
  await openCompletedTaskForReview(page);
  const pictures = page
    .locator("caffold-conversation caffold-user-message caffold-message-attachments")
    .first();
  await expect(pictures.locator(".task-message-attachment")).toHaveCount(2);

  const layout = () => pictures.evaluate((host) => {
    const figures = [...host.shadowRoot.querySelectorAll(".task-message-attachment")]
      .map((figure) => figure.getBoundingClientRect());
    const captions = [...host.shadowRoot.querySelectorAll(".task-message-attachment > figcaption")]
      .map((caption) => Math.round(caption.getBoundingClientRect().height));
    return {
      stacked: figures[1].top >= figures[0].bottom,
      sameEnd: Math.abs(figures[1].right - figures[0].right) < 1,
      captionsEven: new Set(captions).size === 1,
    };
  });

  // Beside the Task list these windows give columns from wide to narrow,
  // through the widths where two pictures would fit side by side.
  for (const width of [1400, 1300, 1250, 1225, 1200, 1175, 1150, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(layout, { message: `${width}px window` })
      .toEqual({ stacked: true, sameEnd: true, captionsEven: true });
  }
});
