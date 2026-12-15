import { expect, test } from "@playwright/test";
import {
  activateActionHintIntoPopover,
  actionHintDialog,
  enterActionHints,
  popoverActionHintDialog,
} from "./support/action-hints.js";
import { AGENT_MODELS_ROUTE, fulfillAgentModels } from "./support/agent-catalog-fixture.js";
import { setPageDisplayLocale } from "./support/display-locale.js";
import { formDialog, formDialogWindow } from "./support/form-dialog.js";
import { installBrowserDefaults, mockTaskStoreStatus } from "./support/browser-defaults.js";
import {
  AGENT_MODELS_FIXTURE,
  captureReviewScreenshot,
  routeTaskUploads,
  withAttachedFiles,
  activeListTask,
  activeTaskProjection,
  canonicalTaskState,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "./support/task-fixtures.js";

const botId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d91";
const taskId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d93";
const now = Date.now() - 60_000;
const task = {
  botId,
  taskId,
  ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  title: "📡 CLI 업데이트 확인",
  cwd: "data/bots/private",
  cwdPath: "data/bots/private",
  relativeCwd: "",
  worktree: null,
  createdMs: now,
  updatedMs: now,
  recencyMs: now,
  unseen: false,
};

function event(id, type, offset, payload) {
  return {
    id,
    taskId,
    type,
    summary: type.replaceAll("_", " "),
    payload: { turnId: "turn", itemId: id, ...payload },
    position: { anchorMs: now + offset, index: 0 },
    observedMs: now + offset,
  };
}

const detail = {
  taskId,
  syncState: "ready",
  revision: 1,
  eventRevision: 1,
  task,
  events: [
    event("ask", "user_message", 1000, {
      text: "Antigravity CLI 변경사항 중에서 Caffold에 반영할 게 있는지 확인해 줘. 수정은 별도 작업으로 맡기고, 끝나면 여기로 알려 줘.",
    }),
    event("answer", "assistant_message", 2000, {
      phase: "final",
      text: "**사용량 표시 오류 한 건을 확인했어요.** 새 버전에서 일부 사용량 구간의 초기화 시각이 빠지면 보고서 전체를 읽지 못했어요.\n\n[Caffold 사용량 표시 수정](/tasks/usage) 작업에 수정을 맡겼어요. 회신이 오면 검증 결과를 알려 드릴게요.",
    }),
    event("done", "turn_completed", 3000, { status: "completed" }),
  ],
  eventsPage: { nextCursor: null },
  pendingApprovals: [],
  eventsRange: { from: null, to: null },
  historyLoading: false,
};

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await installEventSourceMock(page, {
    registryKey: "__botSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => route.fulfill({ json: activeTaskProjection([]) }));
  await page.route(new RegExp(`/api/tasks/${taskId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: detail }),
  );
  const bots = [
    {...activeListTask(task),botId},
    {
      ...task,
      botId:"review-bot",taskId: "review",
      title: "🔎 코드 리뷰",
      ...canonicalTaskState("active"),
    },
    {
      ...task,
      botId:"notes-bot",taskId: "notes",
      title: "🗂️ 프로젝트 기록",
      unseen: true,
    },
  ];
  await page.route(/\/api\/bots(?:\?|$)/, (route) => route.fulfill({ json: bots }));
  await page.route("**/api/bots/*/reorder", (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[3];
    const [moved] = bots.splice(
      bots.findIndex((item) => item.botId === id),
      1,
    );
    const before = route.request().postDataJSON().beforeBotId;
    bots.splice(before ? bots.findIndex((item) => item.botId === before) : bots.length, 0, moved);
    return route.fulfill({ json: null });
  });
});

test(
  "a bot has its own list, conversation and deletion confirmation",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, testInfo) => {
    await page.route("**/api/server/settings", (route) =>
      route.fulfill({
        json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ko" },
      }),
    );
    await page.goto("/bots");
    const list = page.locator("caffold-bot-navigator");
    await expect(list).toBeVisible();
    await expect(list.locator(".open")).toHaveCount(3);
    await captureReviewScreenshot(page, testInfo, "bot-list");
    await list.getByRole("button", { name: "봇 순서 변경" }).click();
    await list.locator(".handle").first().press("ArrowDown");
    await expect(list.locator(".row").nth(1)).toContainText(task.title);
    await expect(list.locator(".handle").nth(1)).toBeEnabled();
    await captureReviewScreenshot(page, testInfo, "bot-order");
    await list.getByRole("button", { name: "봇 순서 변경" }).click();
    await list.getByText(task.title).click();
    await expect(page).toHaveURL(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, detail);
    const header = page.locator("caffold-bot-header");
    await expect(header.getByRole("heading")).toHaveText(task.title);
    await expect(page.getByText("사용량 표시 오류 한 건을 확인했어요.")).toBeVisible();
    await expect(page.locator("caffold-detail-header")).toBeHidden();
    await expect(page.getByText(task.cwd)).toBeHidden();
    await captureReviewScreenshot(page, testInfo, "bot-conversation");
    await header.getByRole("button", { name: "봇 정보" }).click();
    await expect(header.getByText(botId)).toBeVisible();
    await captureReviewScreenshot(page, testInfo, "bot-info");
    await header.locator(".info").getByRole("button", { name: "봇 삭제" }).click();
    await expect(header.getByRole("dialog")).toBeVisible();
    await captureReviewScreenshot(page, testInfo, "bot-delete");
    await expect(header.getByRole("button", { name: "취소" })).toBeFocused();
    await header.getByRole("button", { name: "취소" }).click();
    await expect(header.getByRole("button", { name: "봇 정보" })).toBeFocused();
    await expect(header.getByRole("dialog")).toBeHidden();
  },
);

test(
  "opens a new bot without a directory or a creation request",
  { tag: "@all-viewports" },
  async ({ page }, testInfo) => {
    let created = false;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/api/bots")) created = true;
    });
    await page.route("**/api/server/settings", (route) =>
      route.fulfill({
        json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ko" },
      }),
    );
    await page.goto("/bots");
    await page.locator("caffold-bot-navigator").getByRole("button", { name: "새 봇" }).click();
    await expect(page).toHaveURL("/bots/new");
    await expect(page.getByRole("heading", { name: "새 봇" })).toBeVisible();
    await expect(page.locator("caffold-bot-new:visible caffold-task-directory-field")).toHaveCount(0);
    await expect(page.locator("caffold-bot-new:visible caffold-composer")).toBeVisible();
    expect(created).toBe(false);
    await captureReviewScreenshot(page, testInfo, "bot-new");
  },
);

test("the first message creates one bot and goes to that conversation", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const creations = [];
  const prompts = [];
  await page.route("**/api/bots", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    creations.push(route.request().postDataJSON());
    return route.fulfill({ json: { detail: { ...detail, events: [] } } });
  });
  await page.route(`**/api/tasks/${taskId}/prompts`, (route) => {
    prompts.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        taskId,
        turnId: "first",
        userMessageId: "first-message",
        steered: false,
      },
    });
  });
  await page.goto("/bots/new");
  const prompt = page.locator('caffold-bot-new:visible textarea[name="prompt"]');
  const sent = await routeTaskUploads(page);
  await prompt.fill("Track Antigravity releases");
  await page.locator("caffold-bot-new:visible input[data-composer-file-input]").setInputFiles({
    name: "changes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("sample change"),
  });
  await prompt.press("Enter");
  await expect(page).toHaveURL(`/bots/${botId}`);
  expect(creations).toHaveLength(1);
  expect(creations[0]).toMatchObject({
    titleSource: "Track Antigravity releases",
  });
  expect(creations[0]).not.toHaveProperty("cwd");
  expect(creations[0]).not.toHaveProperty("bot");
  await expect.poll(() => prompts.length).toBe(1);
  expect(sent.uploads).toHaveLength(1);
  expect(sent.uploads[0].taskId).toBe(taskId);
  expect(prompts[0].prompt).toBe(withAttachedFiles("Track Antigravity releases", [sent.uploads[0].path]));
  await expect(page.locator("caffold-bot-header")).toBeVisible();
});

test("deleting a bot confirms the selected ID and returns to Bots", { tag: "@server-changes" }, async ({
  page,
}) => {
  let deleted = false;
  await page.route(`**/api/bots/${botId}`, (route) => {
    deleted = route.request().method() === "DELETE";
    return route.fulfill({ json: null });
  });
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const header = page.locator("caffold-bot-header");
  await header.locator('[popovertarget="info"]').click();
  await header.locator(".info").getByRole("button", { name: "Delete bot" }).click();
  expect(deleted).toBe(false);
  await formDialog(page, { name: "Permanently delete this bot?" })
    .getByRole("button", { name: "Delete permanently" })
    .click();
  await expect(page).toHaveURL("/bots");
  expect(deleted).toBe(true);
  await expect(header).toBeHidden();
});

test("reordering with the keyboard preserves the active bot and draft", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const prompt = page.locator('caffold-composer:visible textarea[name="prompt"]');
  await prompt.fill("확인 중인 초안");
  const list = page.locator("caffold-bot-navigator");
  await list.getByRole("button", { name: "Reorder bots" }).click();
  await list.locator(".handle").first().press("ArrowDown");
  await expect(list.locator(".row").nth(1)).toContainText(task.title);
  await expect(list.locator(".row[aria-current=page]")).toContainText(task.title);
  await expect(list.locator(".handle").nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list.getByRole("button", { name: "Reorder bots" })).toBeFocused();
  await expect(list.locator(".open[aria-current=page]")).toContainText(task.title);
  await expect(prompt).toHaveValue("확인 중인 초안");
  await expect(page).toHaveURL(`/bots/${botId}`);
});

test("a long bot name leaves room for controls and is readable in RTL", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const title = "🔍 " + "مراجعة تغييرات أدوات التطوير ".repeat(9).trim();
  const long = { ...detail, task: { ...task, title } };
  await page.route("**/api/bots", (route) => route.fulfill({ json: [{...activeListTask(long.task),botId}] }));
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({
      json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
    }),
  );
  await page.goto("/bots");
  const list = page.locator("caffold-bot-navigator");
  const name = list.locator(".title");
  await expect(name).toHaveText(title);
  expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await name.click();
  await emitTaskDetailBootstrap(page, long);
  const header = page.locator("caffold-bot-header");
  const info = header.locator('[popovertarget="info"]');
  await expect(info).toBeInViewport();
  await info.click();
  await expect(header.locator(".info").getByText(title)).toBeVisible();
  expect(
    await header
      .locator(".info")
      .evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.getBoundingClientRect().right <= window.innerWidth &&
          el.getBoundingClientRect().left >= 0,
      ),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(header.locator(".info")).toBeHidden();
  await info.click();
  await header.locator('.info [aria-labelledby="delete-label"]').click();
  const dialog = header.locator("caffold-form-dialog");
  await expect(formDialogWindow(dialog)).toBeVisible();
  const fullName = dialog.locator(".bot-name");
  await expect(fullName).toHaveText(title);
  expect(
    await fullName.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth &&
        el.scrollHeight <= el.clientHeight &&
        el.clientHeight > parseFloat(getComputedStyle(el).lineHeight),
    ),
  ).toBe(true);
  await expect(dialog.locator('[data-emphasis="danger"]')).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(info).toBeFocused();
});

test("a Bot notification opens its Bot address above the Bots list", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("caffold-task-navigator")).toBeVisible();
  // The shell starts listening for notifications after it opens the initial route.
  await expect(page.locator("caffold-app-shell")).toHaveAttribute(
    "data-foreground-recovery-trigger",
    "bootstrap",
  );

  await page.evaluate((route) => {
    navigator.serviceWorker.dispatchEvent(new MessageEvent("message", {
      data: { type: "caffold:notification-activation", route },
    }));
  }, `/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await expect(page).toHaveURL(`/bots/${botId}`);
  await expect(page.locator("caffold-bot-header")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/bots");
  await page.goForward();
  await expect(page).toHaveURL(`/bots/${botId}`);
});

test("a Bot conversation at a Task address stays in Tasks and reports a missing Task", { tag: "@server-changes" }, async ({ page }) => {
  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, detail);
  await expect(page.locator("caffold-task-absence")).toContainText("Task not found");
  await expect(page).toHaveURL(`/tasks/${taskId}`);
  await expect(page.locator('button[data-workspace-mode="tasks"]')).toHaveAttribute("aria-current", "");
  await expect(page.locator("caffold-bot-header")).toBeHidden();
});

test("a saved invalid Review address leaves Tasks navigation available", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  const worker = { ...task, botId: undefined, taskId: "worker", title: "Regular Task" };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([worker]) }),
  );
  const address = `/tasks/${taskId}/review?nav=files&view=source&file=sample.txt`;
  await page.addInitScript((tasks) => {
    sessionStorage.setItem("caffold:workspace-tab-routes", JSON.stringify({ tasks }));
  }, address);
  await page.goto("/bots");
  const tasks = page.locator('button[data-workspace-mode="tasks"]');
  if (testInfo.project.use.hasTouch) await tasks.tap();
  else await tasks.click();
  await emitTaskDetailBootstrap(page, detail);
  await expect(page.locator("caffold-task-absence")).toContainText("Task not found");
  await expect(page).toHaveURL(address);
  await expect(tasks).toHaveAttribute("aria-current", "");
  if (testInfo.project.name === "phone") {
    await page.locator(".task-workspace-back").tap();
    await expect(page).toHaveURL("/");
  } else {
    await expect(page.locator("caffold-task-navigator")).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL("/bots");
    await page.goForward();
    await emitTaskDetailBootstrap(page, detail);
    await expect(page.locator("caffold-task-absence")).toContainText("Task not found");
    await expect(page).toHaveURL(address);
  }
  await expect(page.locator('.task-row[data-task-id="worker"]')).toBeVisible();
});

test("an empty Bots tab opens the composer and Back returns to the list", { tag: "@server-steady" }, async ({ page }) => {
  await page.route("**/api/bots", (route) => route.fulfill({ json: [] }));
  await page.goto("/bots");
  const list = page.locator("caffold-bot-navigator");
  await expect(list.locator(".open")).toHaveCount(0);
  await list.getByRole("button", { name: "New bot" }).click();
  await expect(page).toHaveURL("/bots/new");
  await expect(page.locator("caffold-bot-new:visible textarea[name=prompt]")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/bots");
  await expect(list).toBeVisible();
});

test("a mouse drag changes only the bot order and survives reload", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.goto("/bots");
  const list = page.locator("caffold-bot-navigator");
  await list.getByRole("button", { name: "Reorder bots" }).click();
  const rows = list.locator(".row");
  await list
    .locator(".handle")
    .first()
    .dragTo(rows.last(), { targetPosition: { x: 40, y: 29 } });
  await expect(rows.last()).toContainText(task.title);
  await page.reload();
  await expect(rows.last()).toContainText(task.title);
  await expect(rows.first()).toContainText("코드 리뷰");
});

test("bot details copy the ID and expose only the prepared browser", { tag: "@server-changes" }, async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const header = page.locator("caffold-bot-header");
  const info = header.getByRole("button", { name: "Bot details" });
  await info.press("Enter");
  await expect(header.getByRole("link", { name: "View browser" })).toHaveCount(0);
  await header.getByRole("button", { name: "Copy Bot ID" }).press("Enter");
  await expect(header.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(botId);
  await page.keyboard.press("Escape");
  await expect(header.getByText(botId)).toBeHidden();
  await page.evaluate(
    (state) => {
      window.__caffoldTaskSse.source(state.taskId).emit("task-state", state);
    },
    { taskId, task, revision: 2, browserPrepared: true },
  );
  await expect.poll(() => header.evaluate((element) => element.browserPrepared)).toBe(true);
  await info.click();
  await header.getByRole("link", { name: "View browser" }).click();
  await expect(page).toHaveURL(`/bots/${botId}/browser`);
});

test("a failed deletion keeps the active bot in view and can be retried", { tag: "@server-changes" }, async ({ page }) => {
  await page.route(`**/api/bots/${botId}`, (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: "bot_busy", message: "Stop the bot before deleting it." } },
    }),
  );
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const header = page.locator("caffold-bot-header");
  await header.getByRole("button", { name: "Bot details" }).click();
  await header.locator(".info").getByRole("button", { name: "Delete bot" }).click();
  const dialog = formDialog(page, { name: "Permanently delete this bot?" });
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  await expect(dialog.getByText("Stop the bot before deleting it.")).toBeVisible();
  await expect(page).toHaveURL(`/bots/${botId}`);
  await page.route(`**/api/bots/${botId}`, (route) => route.fulfill({ json: null }));
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  await expect(page).toHaveURL("/bots");
});

const worker = {
  ...task,
  botId: undefined,
  taskId: "usage",
  title: "Caffold 사용량 표시 수정",
  cwd: "project",
  cwdPath: "project",
};

function subscriptions() {
  const row = activeListTask(worker);
  return {
    botId,
    sections: [
      { id: "code", name: "Caffold", tasks: [
        { ...row, worktree: true, unseen: true },
        { ...row, taskId: "cli", title: "CLI 버전별 호환성 확인", ...canonicalTaskState("active") },
        { ...row, taskId: "layout", title: "작은 화면에서 승인 요청과 긴 경로의 줄바꿈 점검", worktree: true, ...canonicalTaskState("active", { activeFlags: ["waitingOnApproval"] }) },
      ] },
      { id: "release", name: "릴리스 준비", tasks: [
        { ...row, taskId: "docs", title: "설치 안내 문서 검토", lastCompletedMs: now - 3_600_000 },
        { ...row, taskId: "notes", title: "변경 사항 정리", lastCompletedMs: now - 86_400_000 },
      ] },
    ],
    unsectioned: [],
  };
}

async function publishSubscriptions(page, snapshot) {
  await page.waitForFunction(() => window.__botTaskListSource?.readyState === 1);
  await page.evaluate(list => window.__botTaskListSource.emit("bot-task-list-snapshot", list), snapshot);
}

test("subscribed Tasks stay live without opening a Task or changing the draft", { tag: ["@all-viewports", "@webkit"] }, async ({ page, browserName }, info) => {
  const target = { ...detail, taskId: worker.taskId, task: worker, events: [] };
  await page.route(/\/api\/tasks(?:\?|$)/, route => route.fulfill({ json: activeTaskProjection([worker]) }));
  await page.route("**/api/tasks/usage", route => route.fulfill({ json: target }));
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await setPageDisplayLocale(page, "ko");
  const draft = page.locator('caffold-bot-detail textarea[name="prompt"]:visible');
  await draft.fill("문서 검토가 끝나면 알려 줘.");
  const header = page.locator("caffold-bot-header");
  const subscriptionsButton = header.locator("caffold-bot-subscribed-tasks");
  const opener = subscriptionsButton.getByRole("button", { name: "구독한 작업" });
  const popup = subscriptionsButton.locator("#tasks");
  await opener.click();
  await expect(popup).toContainText("불러오는 중");
  await expect(popup).not.toBeFocused();
  await captureReviewScreenshot(page, info, "subscriptions-loading");
  await publishSubscriptions(page, { botId, sections: [], unsectioned: [] });
  await expect(popup).toContainText("구독한 작업이 없습니다");
  await captureReviewScreenshot(page, info, "subscriptions-empty");
  await page.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  await publishSubscriptions(page, subscriptions());
  // Enter by keyboard. After a click on the opener's SVG, Linux WebKit
  // keeps Tab on the opener if we just focus the same button again.
  const details = header.locator('[popovertarget="info"]');
  const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  await details.focus();
  await page.keyboard.press(`Shift+${tab}`);
  await expect(opener).toBeFocused();
  await page.keyboard.press("Space");
  await expect(popup.locator("h4")).toHaveText(["Caffold", "릴리스 준비"]);
  const heading = popup.getByRole("heading", { name: "구독한 작업", exact: true });
  await expect(heading).toHaveCSS("border-bottom-style", "solid");
  const panel = await popup.boundingBox();
  const divider = await heading.boundingBox();
  expect(divider.x).toBeGreaterThan(panel.x);
  expect(divider.x + divider.width).toBeLessThan(panel.x + panel.width);
  await expect(opener).toBeFocused();
  const rows = popup.locator("section > button");
  await expect(rows).toHaveCount(5);
  await expect(rows.first()).toHaveAttribute("title", worker.title);
  await expect(rows.first()).toHaveAccessibleName(/연결된 워크트리.*완료 · 읽지 않음/);
  await expect(rows.first().locator(".task-worktree")).toBeVisible();
  await expect(rows.first().locator(".task-unseen")).toBeVisible();
  await expect(rows.nth(1)).toHaveAttribute("aria-busy", "true");
  await expect(rows.nth(1).locator("caffold-conversation-status-chip")).toHaveAttribute("data-status", "running");
  await expect(rows.nth(2).locator("caffold-conversation-status-chip")).toHaveAttribute("data-status", "waiting_for_approval");
  await expect(rows.last().locator("time")).toBeVisible();
  await expect(popup).toBeInViewport({ ratio: 0.99 });
  expect(await popup.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await captureReviewScreenshot(page, info, "subscriptions-list");
  await page.keyboard.press(tab);
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await expect(draft).toHaveValue("문서 검토가 끝나면 알려 줘.");
  await opener.click();
  await details.click();
  await expect(popup).toBeHidden();
  await expect(header.locator(".info")).toBeVisible();
  await opener.click();
  await expect(header.locator(".info")).toBeHidden();
  await expect(rows.first().locator(".task-unseen")).toBeVisible();
  const first = rows.first();
  if (info.project.use.hasTouch) await first.tap();
  else await first.click();
  await expect(page).toHaveURL("/tasks/usage");
  await emitTaskDetailBootstrap(page, target);
  await expect(page.getByRole("heading", { name: worker.title, exact: true })).toBeVisible();
  await page.waitForFunction(() => window.__botTaskListSource.closed);
  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.locator('[data-workspace-mode="bots"]').click();
  await expect(page).toHaveURL(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await expect(draft).toHaveValue("문서 검토가 끝나면 알려 줘.");
});

test("subscribed Tasks explain why opening is blocked in the current language", { tag: "@server-changes" }, async ({ page }) => {
  await page.route("**/api/task-store/status", route => route.fulfill({
    json: mockTaskStoreStatus({ state: "failed", blocksTaskOperations: true }),
  }));
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await publishSubscriptions(page, subscriptions());
  const header = page.locator("caffold-bot-header");
  await header.locator('[popovertarget="tasks"]').click();
  const first = header.locator("#tasks section > button").first();
  await expect(first).toBeDisabled();
  await expect(first).toHaveAttribute("title", "Task data upgrade failed");
  await setPageDisplayLocale(page, "ko");
  await expect(first).toHaveAttribute("title", "작업 데이터 업그레이드 실패");
  await expect(first).toBeDisabled();
});

test("the subscribed Tasks can retry their own channel and scroll a long list", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, info) => {
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await setPageDisplayLocale(page, "ko");
  await page.waitForFunction(() => window.__botTaskListSource?.readyState === 1);
  await page.evaluate(() => {
    window.__failedList = window.__botTaskListSource;
    window.__failedList.emitChannelError();
  });
  const header = page.locator("caffold-bot-header");
  const opener = header.locator('[popovertarget="tasks"]');
  await opener.click();
  const popup = header.locator("#tasks");
  await expect(popup.getByRole("alert")).toBeVisible();
  const retry = popup.getByRole("button", { name: "다시 시도", exact: true });
  await expect(retry.locator('svg[aria-hidden="true"]')).toBeVisible();
  expect(await popup.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await captureReviewScreenshot(page, info, "subscriptions-error");
  await retry.press("Enter");
  await expect(popup).toContainText("불러오는 중");
  await expect(opener).toBeFocused();
  await page.waitForFunction(() => window.__failedList.closed && window.__botTaskListSource !== window.__failedList);
  const list = subscriptions();
  list.sections = [list.sections[0]];
  const tasks = list.sections[0].tasks;
  for (let i = 1; i <= 30; i++) {
    tasks.push({ ...tasks[0], taskId: "item-" + i, title: `버전별 호환성 검토 ${i}`, unseen: false });
  }
  await publishSubscriptions(page, list);
  const last = popup.locator("section > button").last();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await last.focus();
  const offset = await popup.evaluate(el => el.scrollTop);
  expect(offset).toBeGreaterThan(0);
  tasks.at(-1).title = "호환성 검토 완료";
  await publishSubscriptions(page, list);
  await expect(last).toContainText("호환성 검토 완료");
  await expect(last).toBeFocused();
  expect(await popup.evaluate(el => el.scrollTop)).toBe(offset);
  await captureReviewScreenshot(page, info, "subscriptions-scroll");
  tasks.pop();
  await publishSubscriptions(page, list);
  await expect(popup.locator("section > button")).toHaveCount(tasks.length);
  await expect(popup).toBeVisible();
  await expect(opener).toBeFocused();
  await page.evaluate(() => window.__botTaskListSource.emitChannelError());
  await expect(popup.getByRole("alert")).toBeVisible();
  await expect(popup.locator("section > button")).toHaveCount(tasks.length);
  await header.getByRole("heading", { name: task.title }).click();
  await expect(popup).toBeHidden();
});

test("subscribed Tasks fit long RTL labels and maximum text size", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("caffold:settings", JSON.stringify({
    interfaceScalePercent: 120, themeMode: "dark",
  })));
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await setPageDisplayLocale(page, "ko");
  const header = page.locator("caffold-bot-header");
  const popup = header.locator("#tasks");
  const list = subscriptions();
  await publishSubscriptions(page, list);
  await header.locator('[popovertarget="tasks"]').click();
  const rows = popup.locator("section > button");
  await expect(rows).toHaveCount(5);
  await expect(popup).toBeInViewport({ ratio: 0.99 });
  await captureReviewScreenshot(page, info, "subscriptions-dark");
  if (info.project.name === "phone") await page.setViewportSize({ width: 320, height: 680 });
  list.sections[0].name = "التحقق من توافق الإصدار الجديد";
  list.sections[0].tasks[0].title = "مراجعة توافق واجهة سطر الأوامر مع الإصدارات السابقة والتحقق من نتائج الاختبارات على جميع أنظمة التشغيل المدعومة";
  await setPageDisplayLocale(page, "ar");
  await expect(header.getByRole("button", { name: "المهام المُتابَعة" })).toHaveAttribute("title", "المهام المُتابَعة");
  await publishSubscriptions(page, list);
  await expect(popup.locator("h4").first()).toHaveText(list.sections[0].name);
  await expect(rows.first()).toHaveAttribute("title", list.sections[0].tasks[0].title);
  await expect(rows.first().locator(".task-worktree")).toBeInViewport();
  await expect(rows.first().locator(".task-unseen")).toBeInViewport();
  const longTitle = rows.first().locator(".task-title");
  expect(await longTitle.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(longTitle).toHaveCSS("text-overflow", "ellipsis");
  await expect(popup).toBeInViewport({ ratio: 0.99 });
  expect(await popup.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await captureReviewScreenshot(page, info, "subscriptions-rtl");
});

test("Action Hints reach subscribed Tasks and open recovery", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  const recovery = { ...worker, recovery: { reason: "sectionPlacementPending", actions: ["recheck"] } };
  const projection = activeTaskProjection([], [recovery]);
  await page.route(/\/api\/tasks(?:\?|$)/, route => route.fulfill({ json: projection }));
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await publishSubscriptions(page, { botId, sections: [], unsectioned: [activeListTask(worker)] });
  await activateActionHintIntoPopover(page, "Subscribed Tasks");
  await expect(page.locator("caffold-bot-subscribed-tasks .task-recovery")).toBeVisible();
  const hints = popoverActionHintDialog(page);
  const hint = hints.locator("[data-action-hint-code]").filter({ visible: true });
  await expect(hint).toHaveCount(1);
  const code = await hint.getAttribute("data-action-hint-code");
  await page.keyboard.type(code.toLowerCase());
  await expect(page).toHaveURL("/tasks/usage/recovery");
  await expect(page.locator("caffold-task-recovery")).toBeVisible();
  await expect(page.locator(".task-recovery-thread code")).toHaveText(worker.taskId);
});

test("Caffold turn updates and a direct report remain separate in the bot conversation", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, info) => {
  await page.goto(`/bots/${botId}`);
  const events = [...detail.events];
  for (const [i, kind] of ["completed", "failed"].entries()) {
    const title = i ? "Windows 설치 확인" : worker.title;
    const id = i ? "package" : worker.taskId;
    const taskPath = "/tasks/" + id;
    const header = `type = "task-turn-event"\ntaskId = "${id}"\ntitle = "${title}"\ntaskPath = "${taskPath}"\nkind = "${kind}"`;
    const turnId = "notification-" + i;
    events.push(event(turnId, "user_message", 4000 + i * 2000, {
      turnId, text: `A turn ${kind} in this subscribed Task.`,
      sentByAgent: { type: "task-turn-event", taskId: id, title, taskPath, kind, header },
    }));
    events.push(event(turnId + "-end", "turn_completed", 4500 + i * 2000, { turnId, status: "completed" }));
  }
  events.push(event("report", "user_message", 9000, {
    turnId: "report", text: "사용량 표시를 수정하고 회귀 테스트를 마쳤습니다.",
    sentByAgent: { type: "task-prompt", fromTaskId: "usage", requestId: "report", header: 'type = "task-prompt"' },
  }));
  await emitTaskDetailBootstrap(page, { ...detail, events });
  await setPageDisplayLocale(page, "ko");
  const updates = page.getByRole("button", { name: "Caffold 작업 알림" });
  await expect(updates).toHaveCount(2);
  const messages = page.locator("caffold-user-message");
  await expect(messages.filter({ hasText: "한 턴이 끝났습니다." }).getByRole("link")).toHaveAttribute("href", "/tasks/usage");
  await expect(messages.filter({ hasText: "턴 실행에 실패했습니다." }).getByRole("link")).toHaveAttribute("href", "/tasks/package");
  await expect(messages.filter({ hasText: "회귀 테스트" })).toBeVisible();
  await captureReviewScreenshot(page, info, "subscription-events");
  await updates.last().click();
  const original = page.locator("caffold-agent-message-dialog pre");
  await expect(original).toContainText('kind = "failed"');
  await expect(original).not.toContainText("turnId");
  await captureReviewScreenshot(page, info, "subscription-event-details");
  await page.keyboard.press("Escape");
  await expect(original).toBeHidden();
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  const target = { ...detail, taskId: worker.taskId, task: worker, events: [] };
  await page.route(/\/api\/tasks(?:\?|$)/, route => route.fulfill({ json: activeTaskProjection([worker]) }));
  await page.route("**/api/tasks/usage", route => route.fulfill({ json: target }));
  await messages.filter({ hasText: "한 턴이 끝났습니다." }).getByRole("link").press("Enter");
  await expect(page).toHaveURL("/tasks/usage");
  await emitTaskDetailBootstrap(page, target);
  await expect(page.getByRole("heading", { name: worker.title, exact: true })).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
});

test("a delegated Task link opens its conversation in the same document", { tag: "@server-changes" }, async ({ page, context }) => {
  const workerDetail = { ...detail, taskId: worker.taskId, task: worker, events: [] };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([worker]) }),
  );
  await page.route("**/api/tasks/usage", (route) => route.fulfill({ json: workerDetail }));

  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const link = page.getByRole("link", { name: worker.title });
  await expect(link).toHaveAttribute("href", "/tasks/usage");
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  await link.click();
  await expect(page).toHaveURL("/tasks/usage");
  await emitTaskDetailBootstrap(page, workerDetail);
  await expect(page.getByRole("heading", { name: worker.title, exact: true })).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
  expect(context.pages()).toHaveLength(1);
});

test("a Bot shows an original attachment as text and keeps Tasks reachable", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  const path = ".caffold/uploads/20261214-120000-abcd/sample.txt";
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, {
    ...detail,
    events: [event("answer", "assistant_message", 2000, {
      phase: "final", text: `[Sample file](${path})`,
    })],
    fileLinks: [{
      eventId: "answer", linkId: 0, target: path, status: "resolved",
      path: `${task.cwdPath}/${path}`, taskRelativePath: path,
    }],
  });
  const message = page.locator("caffold-bot-detail caffold-markdown");
  await expect(message.getByText("Sample file", { exact: true })).toBeVisible();
  await expect(message.locator("a")).toHaveCount(0);
  if (testInfo.project.name === "phone") {
    await page.locator(".task-workspace-back").tap();
    await expect(page).toHaveURL("/bots");
  }
  const tasks = page.locator('button[data-workspace-mode="tasks"]');
  if (testInfo.project.use.hasTouch) await tasks.tap();
  else await tasks.click();
  await expect(page).toHaveURL("/");
  await expect(tasks).toHaveAttribute("aria-current", "");
  await expect(page.getByRole("textbox", { name: "New task prompt" })).toBeVisible();
});

test("a Bot previews its local picture and follows a linked picture in the same tab", { tag: ["@server-changes", "@webkit"] }, async ({ page, context }) => {
  const pictured = {
    ...detail,
    events: [
      event("answer", "assistant_message", 2000, {
        phase: "final",
        text: [
          "![Sketch](../../../preview-image.svg)",
          "[![Worker](../../../preview-image.svg)](/tasks/worker)",
        ].join("\n\n"),
      }),
    ],
  };
  const worker = {
    ...task,
    botId: undefined,
    taskId: "worker",
    title: "Design review",
    cwd: "src",
    cwdPath: "src",
  };
  const destination = { ...detail, taskId: worker.taskId, task: worker, events: [] };
  await page.route(`**/api/tasks/${taskId}`, (route) => route.fulfill({ json: pictured }));
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([worker]) }),
  );
  await page.route("**/api/tasks/worker", (route) => route.fulfill({ json: destination }));
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, pictured);

  const bot = page.locator("caffold-bots-page");
  const preview = bot.getByRole("button", { name: "Preview Sketch" });
  await preview.click();
  const dialog = bot.locator(":scope > caffold-image-preview-dialog");
  await expect(dialog.locator("[data-task-image-preview-image]")).toHaveJSProperty("naturalWidth", 80);
  await page.keyboard.press("Escape");
  await expect(preview).toBeFocused();

  const link = bot.getByRole("link", { name: "Worker" });
  await expect(link).not.toHaveAttribute("target");
  await expect(link.locator("button")).toHaveCount(0);
  const start = await page.evaluate(() => performance.timeOrigin);
  await link.press("Enter");
  await expect(page).toHaveURL("/tasks/worker");
  await emitTaskDetailBootstrap(page, destination);
  await expect(page.getByRole("heading", { name: worker.title, exact: true })).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
  expect(context.pages()).toHaveLength(1);
});

test("a failed first upload keeps the message on its single registered bot", { tag: "@server-changes" }, async ({ page }) => {
  let created = 0;
  const prompts = [];
  await page.route("**/api/bots", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    created++;
    return route.fulfill({ json: { detail: { ...detail, events: [] } } });
  });
  await page.route(`**/api/tasks/${taskId}/prompts`, (route) => {
    prompts.push(route.request().postDataJSON());
    return route.fulfill({ json: { taskId, turnId: "one", userMessageId: "msg", steered: false } });
  });
  const sent = await routeTaskUploads(page);
  await page.route(
    `**/api/tasks/${taskId}/uploads/*/*`,
    (route) =>
      route.fulfill({
        status: 409,
        json: { error: { code: "upload_conflict", message: "The file already exists." } },
      }),
    { times: 1 },
  );
  await page.goto("/bots/new");
  const draft = page.locator("caffold-bot-new:visible");
  await draft.locator("textarea[name=prompt]").fill("Check for changes");
  await draft.locator("input[data-composer-file-input]").setInputFiles({
    name: "release.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("release"),
  });
  await draft.locator("textarea[name=prompt]").press("Enter");
  await expect(page).toHaveURL(`/bots/${botId}`);
  const composer = page.locator("caffold-composer:visible");
  const prompt = composer.locator("textarea[name=prompt]");
  await expect(prompt).toHaveValue("Check for changes");
  await expect(composer.getByRole("alert")).toContainText("Could not upload release.txt");
  await expect(composer.getByRole("button", { name: "Remove release.txt" })).toBeVisible();
  expect(prompts).toHaveLength(0);
  await prompt.press("Enter");
  await expect.poll(() => prompts.length).toBe(1);
  expect(created).toBe(1);
  expect(sent.uploads).toHaveLength(1);
  expect(sent.uploads[0].taskId).toBe(taskId);
});

// Render the existing Tasks controls first. The reference follows the person's
// text size and theme, including the size of the touch targets on a phone.
test(
  "bot list, details and deletion match Tasks at maximum interface size",
  { tag: "@all-viewports" },
  async ({ page }, testInfo) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        "caffold:settings",
        JSON.stringify({
          interfaceScalePercent: 120,
          conversationTextPx: 20,
          codeTextPx: 20,
          themeMode: "dark",
        }),
      ),
    );
    const worker = {
      ...task,
      botId: undefined,
      id: "worker",
      taskId: "worker",
      cwd: "project",
      cwdPath: "project",
    };
    const archived = {
      ...worker,
      id: "old",
      taskId: "old",
      title: "Release notes",
      conversationAvailable: true,
    };
    await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
      route.fulfill({ json: activeTaskProjection([worker]) }),
    );
    await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
      route.fulfill({ json: { tasks: [archived], nextCursor: null } }),
    );
    const workerDetail = { ...detail, taskId: "worker", task: worker, events: [] };
    await page.route("**/api/tasks/worker", (route) => route.fulfill({ json: workerDetail }));

    const appearance = (locator, properties) =>
      locator.evaluate((element, keys) => {
        const style = getComputedStyle(element);
        return Object.fromEntries(keys.map((key) => [key, style[key]]));
      }, properties);
    const type = ["fontFamily", "fontSize", "fontWeight", "lineHeight"];
    const row = ["height", "padding", "borderRadius", "width", ...type];
    const action = ["padding", "borderRadius", "columnGap", ...type];
    const button = ["height", "padding", "borderRadius", "backgroundColor", "color", "gap", ...type];

    await page.goto("/tasks");
    const taskRow = page.locator("caffold-active-task-row .task-row").first();
    await expect(taskRow).toBeVisible();
    const taskRowLook = await appearance(taskRow, row);
    const taskTitle = await appearance(taskRow.locator(".task-row-title"), type);
    const taskHeader = await appearance(page.locator(".task-list-primary-header"), ["height", "padding"]);
    const taskTools = await appearance(page.locator(".task-list-primary-actions"), [
      "gap",
      "marginInlineEnd",
    ]);
    await captureReviewScreenshot(page, testInfo, "bot-reference-list-large-dark");
    await page.getByRole("button", { name: "Delete Release notes", exact: true }).click();
    const reference = page.locator("caffold-task-archived-delete-dialog caffold-form-dialog");
    await expect(formDialogWindow(reference)).toBeVisible();
    await page.mouse.move(0, 0);
    const frame = ["width", "boxShadow", "borderColor", "borderRadius", "backgroundColor"];
    const taskFrame = await appearance(formDialogWindow(reference), frame);
    const taskName = await appearance(reference.locator('[slot="description"]').first(), type);
    const cancel = await appearance(reference.locator('button[value="cancel"]'), button);
    const deletion = await appearance(reference.locator('button[data-emphasis="danger"]'), button);
    await captureReviewScreenshot(page, testInfo, "bot-reference-delete-large-dark");
    await page.keyboard.press("Escape");
    await taskRow.click();
    await emitTaskDetailBootstrap(page, workerDetail);
    await page.locator(".task-detail-info-button").click();
    const taskPopover = page.locator(".task-detail-popover");
    await expect(taskPopover).toBeVisible();
    const heading = await appearance(taskPopover.locator(".task-detail-popover-title"), type);
    const id = await appearance(taskPopover.locator('[data-task-info-field="thread"]'), type);
    const archive = await appearance(taskPopover.locator('[data-task-info-action="archive"]'), action);
    const description = await appearance(
      taskPopover.locator('[data-task-info-action="archive"] .task-detail-action-description'),
      type,
    );

    await captureReviewScreenshot(page, testInfo, "bot-reference-info-large-dark");

    await page.goto("/bots");
    const list = page.locator("caffold-bot-navigator");
    const botRow = list.locator(".open").first();
    await expect(botRow).toBeVisible();
    expect(await appearance(botRow, row)).toEqual(taskRowLook);
    expect(await appearance(botRow.locator(".title"), type)).toEqual(taskTitle);
    expect(await appearance(list.locator("header"), ["height", "padding"])).toEqual(taskHeader);
    expect(await appearance(list.locator(".actions"), ["gap", "marginInlineEnd"])).toEqual(taskTools);
    await captureReviewScreenshot(page, testInfo, "bot-list-large-dark");
    await botRow.click();
    await emitTaskDetailBootstrap(page, detail);
    const header = page.locator("caffold-bot-header");
    await header.getByRole("button", { name: "Bot details" }).click();
    const info = header.locator(".info");
    await expect(info.locator("caffold-copy-value")).toBeVisible();
    expect(await appearance(info.locator(".title"), type)).toEqual(heading);
    expect(await appearance(info.locator(".id-value"), type)).toEqual(id);
    expect(await appearance(info.locator(".action"), action)).toEqual(archive);
    expect(await appearance(info.locator(".description"), type)).toEqual(description);
    await captureReviewScreenshot(page, testInfo, "bot-info-large-dark");
    await info.getByRole("button", { name: "Delete bot" }).click();
    const dialog = formDialog(page, { name: "Permanently delete this bot?" });
    await expect(formDialogWindow(dialog)).toBeVisible();
    await page.mouse.move(0, 0);
    expect(await appearance(formDialogWindow(dialog), frame)).toEqual(taskFrame);
    expect(await appearance(dialog.locator('[slot="description"]').first(), type)).toEqual(taskName);
    expect(await appearance(dialog.locator('button[value="cancel"]'), button)).toEqual(cancel);
    expect(await appearance(dialog.locator('button[data-emphasis="danger"]'), button)).toEqual(deletion);
    await captureReviewScreenshot(page, testInfo, "bot-delete-large-dark");
  },
);

test("action hints follow the bot into its details and deletion confirmation", { tag: ["@server-steady", "@webkit"] }, async ({ page }) => {
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await activateActionHintIntoPopover(page, "Bot details");
  const hints = popoverActionHintDialog(page);
  await expect(hints.getByLabel("Copy Bot ID")).toBeVisible();
  const code = await hints.getByLabel("Delete bot").getAttribute("data-action-hint-code");
  expect(code).toMatch(/^[A-Z]+$/);
  await page.keyboard.type(code.toLowerCase());
  const dialog = formDialog(page, { name: "Permanently delete this bot?" });
  await expect(formDialogWindow(dialog)).toBeVisible();
  const actions = actionHintDialog(page);
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("f");
  await expect(actions.getByLabel("Delete permanently")).toBeVisible();
  const cancel = await actions.getByLabel("Cancel").getAttribute("data-action-hint-code");
  expect(cancel).toMatch(/^[A-Z]+$/);
  await page.keyboard.type(cancel.toLowerCase());
  await expect(formDialogWindow(dialog)).toBeHidden();
  await expect(page.getByRole("button", { name: "Bot details" })).toBeFocused();
});

test("on touch screens only the right grip drags a bot", { tag: ["@phone", "@foldable"] }, async ({
  page,
}) => {
  await page.goto("/bots");
  const list = page.locator("caffold-bot-navigator");
  await list.getByRole("button", { name: "Reorder bots" }).tap();
  const rows = list.locator(".row");
  const grip = list.locator(".handle").first();
  await expect(grip).toHaveCSS("touch-action", "none");
  await expect(rows.first().locator(".title")).toHaveCSS("touch-action", "auto");
  const start = await grip.boundingBox();
  const end = await rows.last().boundingBox();
  const x = Math.round(start.x + start.width / 2);
  const y = Math.round(start.y + start.height / 2);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x, y: Math.round(end.y + end.height - 3) }],
  });
  await expect(rows.last()).toHaveAttribute("data-drop", "after");
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(rows.last()).toContainText(task.title);
  await expect(rows.last().locator(".handle")).toBeEnabled();
});

test("a bot's status, details and deletion follow the open conversation and display language", { tag: "@server-changes" }, async ({ page }) => {
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const header = page.locator("caffold-bot-header");
  const info = header.locator(".info");
  const trigger = header.getByRole("button", { name: "Bot details" });
  await trigger.click();
  await expect(info.getByRole("button", { name: "Copy Bot ID" })).toBeVisible();
  const running = { ...task, ...canonicalTaskState("active", { turnId: "next", startedAtMs: now }) };
  await page.evaluate(
    (state) => {
      window.__caffoldTaskSse.source(state.taskId).emit("task-state", state);
    },
    { taskId, task: running, revision: 2 },
  );
  await expect(trigger.locator("caffold-conversation-status-chip")).toBeVisible();
  await expect(info.getByRole("button", { name: "Delete bot" })).toBeDisabled();
  await setPageDisplayLocale(page, "ko");
  await expect(info.getByRole("button", { name: "봇 ID 복사" })).toBeVisible();
  await expect(info.getByRole("button", { name: "봇 삭제" })).toBeDisabled();
  await page.evaluate(
    (state) => {
      window.__caffoldTaskSse.source(state.taskId).emit("task-state", state);
    },
    { taskId, task, revision: 3 },
  );
  await info.getByRole("button", { name: "봇 삭제" }).click();
  const dialog = formDialog(page, { name: "봇을 영구 삭제할까요?" });
  await expect(dialog.getByRole("button", { name: "영구 삭제" })).toBeEnabled();
  await expect(dialog).toContainText("노트와 맡긴 작업은 남습니다.");
  await setPageDisplayLocale(page, "en");
  await expect(
    formDialog(page, { name: "Permanently delete this bot?" }).getByRole("button", {
      name: "Delete permanently",
    }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test(
  "a bot hands off only its conversation to a new bot in another agent",
  { tag: "@all-viewports" },
  async ({ page }, testInfo) => {
    await page.route(AGENT_MODELS_ROUTE, (route) =>
      fulfillAgentModels(route, {
        json: {
          models: [
            AGENT_MODELS_FIXTURE.models[0],
            { provider: "claude", model: "claude-model", displayName: "Claude", isDefault: true, efforts: [], speeds: [] },
          ],
          unavailable: [],
        },
      }),
    );
    const source = { ...detail, provider: "claude", workspaceAccess: { mode: "readWrite" } };
    const target = {
      ...source, taskId: "next-conversation", provider: "codex", events: [],
      task: { ...task, botId: "next-bot", taskId: "next-conversation", title: "Next bot" },
    };
    const creations = [];
    const prompts = [];
    await page.route("**/api/bots", (route) => {
      if (route.request().method() === "POST") {
        creations.push(route.request().postDataJSON());
        return route.fulfill({ json: { detail: target } });
      }
      return route.fulfill({ json: creations.length ? [target.task, source.task] : [source.task] });
    });
    await page.route("**/api/tasks/next-conversation", (route) => route.fulfill({ json: target }));
    await page.route("**/api/tasks/*/prompts", (route) => {
      prompts.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
      return route.fulfill({ json: { taskId: target.taskId, turnId: "preparation", userMessageId: "intro", steered: false } });
    });

    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, source);
    const composer = page.locator("caffold-bot-detail caffold-composer:visible");
    const model = composer.getByRole("button", { name: /^Choose model/ });
    await model.click();
    const menu = composer.locator(".task-model-popover");
    await menu.getByRole("button", { name: "Codex", exact: true }).click();
    await menu.getByRole("button", { name: "Continue with Codex", exact: true }).click();
    const dialog = formDialog(page, { name: "Continue with another agent", exact: true });
    await expect(dialog).toContainText("Replies to earlier requests will still go to this bot");
    await captureReviewScreenshot(page, testInfo, "bot-handoff");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(creations).toHaveLength(0);
    await model.click();
    await menu.getByRole("button", { name: "Codex", exact: true }).click();
    await menu.getByRole("button", { name: "Continue with Codex", exact: true }).click();
    await dialog.getByRole("button", { name: "Continue with selected agent" }).click();
    await expect(page).toHaveURL("/bots/next-bot");
    await expect.poll(() => prompts.length).toBe(1);
    expect(creations).toHaveLength(1);
    expect(creations[0].provider).toBe("codex");
    expect(prompts[0].path).toBe("/api/tasks/next-conversation/prompts");
    expect(prompts[0].body.prompt).toContain("read_bot_history");
    expect(prompts[0].body.prompt).toContain(botId);
    expect(prompts[0].body.prompt).not.toContain(taskId);
  },
);

test(
  "a bot browser fills the workspace and preserves the conversation draft when folded",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page, context }, testInfo) => {
    const site = await context.newPage();
    await site.setContent("<main style='font:20px sans-serif;padding:36px'><h1>CLI releases</h1><p>Release notes</p></main>");
    const data = (await site.screenshot({ type: "jpeg" })).toString("base64");
    await site.close();
    let connections = 0;
    await page.routeWebSocket(`**/api/tasks/${taskId}/browser/stream*`, (socket) => {
      connections++;
      socket.send(JSON.stringify({ kind: "frame", origin: "https://releases.example", data, request: null }));
    });
    await page.goto(`/bots/${botId}/browser`);
    await emitTaskDetailBootstrap(page, { ...detail, browserPrepared: true });
    const view = page.locator("caffold-browser-view");
    await expect(view.locator("img")).toBeVisible();
    const workspace = page.locator("caffold-task-workspace");
    await captureReviewScreenshot(page, testInfo, "bot-browser-watch");
    expect(await view.boundingBox()).toEqual(await workspace.boundingBox());
    await expect(workspace.locator(".task-workspace-master-pane")).toBeHidden();
    await expect(workspace.locator(".task-workspace-master-detail > caffold-pane-resizer")).toBeHidden();
    await expect(workspace.locator("caffold-task-workspace-navigation")).toBeHidden();
    await expect(workspace.locator(".task-workspace-route-controls")).toBeHidden();
    await expect(workspace.locator("caffold-bot-header")).toBeHidden();

    const card = page.locator("caffold-bot-detail caffold-floating-conversation");
    const open = card.getByRole("button", { name: /Show the conversation/ });
    await open.click();
    const draft = card.locator('textarea[name="prompt"]');
    await draft.fill("Check this changelog");
    await captureReviewScreenshot(page, testInfo, "bot-browser");
    await card.getByRole("button", { name: "Fold the conversation" }).click();
    await open.click();
    await expect(draft).toHaveValue("Check this changelog");
    expect(connections).toBe(1);
    await card.getByRole("button", { name: "Fold the conversation" }).click();
    await view.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page).toHaveURL(`/bots/${botId}`);
    await expect(workspace.locator("caffold-bot-header")).toBeVisible();
    await expect(draft).toHaveValue("Check this changelog");
  },
);

test(
  "opening the browser from Bot details preserves the list width and collapse choice",
  { tag: ["@desktop", "@foldable"] },
  async ({ page }) => {
    await page.routeWebSocket(`**/api/tasks/${taskId}/browser/stream*`, (socket) => {
      socket.send(JSON.stringify({ kind: "empty", request: null }));
    });
    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, { ...detail, browserPrepared: true });
    const list = page.locator(".task-workspace-master-pane");
    const divider = page.locator(".task-workspace-master-detail > caffold-pane-resizer");
    const toggle = page.locator(".task-workspace-side-pane-toggle");
    const info = page.getByRole("button", { name: "Bot details" });
    const link = page.getByRole("link", { name: "View browser" });
    const view = page.locator("caffold-browser-view");
    await divider.press("Home");
    await expect(divider).toHaveAttribute("aria-valuenow", "280");
    const size = await list.boundingBox();

    await info.click();
    await link.click();
    await expect(view.getByText("There are no open tabs.")).toBeVisible();
    await expect(list).toBeHidden();
    const hints = await enterActionHints(page);
    await expect(hints.getByRole("button", { name: / — Close$/ })).toBeVisible();
    await expect(hints.getByRole("button", { name: /navigation pane/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator(".task-workspace-surface")).toBeFocused();
    await page.keyboard.press("Meta+KeyB");
    await view.getByRole("button", { name: "Close", exact: true }).click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await list.boundingBox()).toEqual(size);

    await toggle.click();
    await expect(list).toBeHidden();
    await info.click();
    await link.click();
    await expect(view).toBeVisible();
    await expect(toggle).toBeHidden();
    await page.keyboard.press("Control+Shift+KeyB");
    await page.goBack();
    await expect(info).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(list).toBeHidden();
  },
);

test(
  "removing the bot while watching its browser restores workspace navigation",
  { tag: ["@desktop", "@phone"] },
  async ({ page }, testInfo) => {
    await page.routeWebSocket(`**/api/tasks/${taskId}/browser/stream*`, (socket) => {
      socket.send(JSON.stringify({ kind: "empty", request: null }));
    });
    await page.goto(`/bots/${botId}/browser`);
    await emitTaskDetailBootstrap(page, { ...detail, browserPrepared: true });
    const view = page.locator("caffold-browser-view");
    await expect(view).toBeVisible();
    await page.evaluate(() => window.__botListSource.emit("bot-list-snapshot", []));
    await expect(page.locator("caffold-bot-detail").getByRole("status").locator("h3")).toHaveText("Bot not found");
    await expect(view).toBeHidden();
    if (testInfo.project.name === "phone") {
      await page.locator(".task-workspace-back").click();
      await expect(page).toHaveURL(`/bots/${botId}`);
      await page.locator(".task-workspace-back").click();
    }
    await expect(page.locator("caffold-bot-navigator")).toBeVisible();
  },
);

test("a bot list update preserves the draft and a deleted bot cannot be opened", { tag: "@server-changes" }, async ({ page }) => {
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const draft = page.locator('caffold-bot-detail textarea[name="prompt"]:visible');
  await draft.fill("An unsent follow-up");
  await page.evaluate((rows) => {
    window.__botListSource.emit("bot-list-snapshot", rows);
  }, [{ ...task, title: "Daily changes" }]);
  await expect(page.locator("caffold-bot-navigator .open")).toContainText("Daily changes");
  await expect(draft).toHaveValue("An unsent follow-up");
  await page.evaluate(() => window.__botListSource.emit("bot-list-snapshot", []));
  const missing = page.locator("caffold-bot-detail").getByRole("status").locator("h3");
  await expect(missing).toHaveText("Bot not found");
  await expect(draft).toBeHidden();
  await page.route("**/api/bots", (route) => route.fulfill({ json: [] }));
  await page.reload();
  await expect(missing).toHaveText("Bot not found");
  await expect(draft).toBeHidden();
});

test("a removed bot is shown as a missing Task is, below a header that leaves Back its room", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await page.evaluate(() => window.__botListSource.emit("bot-list-snapshot", []));
  const view = page.locator("caffold-bot-detail");
  const heading = view.getByRole("status");
  await expect(heading.locator("h3")).toHaveText("Bot not found");
  await expect(heading.locator("svg")).toBeVisible();
  await expect(view.getByRole("heading", { level: 2 })).toHaveText("Unavailable Bot");
  await expect(view.locator(".absence-description p")).toHaveText([
    "Caffold has no record of this Bot.",
    "It may have been deleted, or the link may be wrong.",
  ]);
  await expect(view.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(view.getByRole("alert")).toHaveCount(0);

  const header = await view.locator(".absence-header").boundingBox();
  const title = await view.getByRole("heading", { level: 2 }).boundingBox();
  const content = await heading.boundingBox();
  expect(content.y).toBeGreaterThanOrEqual(header.y + header.height);
  if (testInfo.project.name === "phone") {
    const back = await page.locator(".task-workspace-back").boundingBox();
    expect(back.y + back.height).toBeLessThanOrEqual(header.y + header.height);
    expect(title.x).toBeGreaterThanOrEqual(back.x + back.width);
  }
});

test("an unreadable bot conversation shows its reason and Retry at the top", { tag: "@server-changes" }, async ({ page }) => {
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await page.evaluate((taskId) => {
    window.__taskDetailSource.emit("task-sync", {
      taskId,
      revision: 2,
      reason: "canonical-source-error",
      detail: {
        taskId,
        syncState: "loading",
        revision: 2,
        eventRevision: 0,
        task: null,
        events: [],
        eventsPage: { nextCursor: null },
        pendingApprovals: [],
        eventsRange: null,
        historyLoading: true,
      },
      error: "subscribed thread metadata is missing",
    });
  }, taskId);

  const alert = page.locator("caffold-bot-detail").getByRole("alert");
  await expect(alert.locator("p")).toHaveText([
    "Bot conversation is temporarily unavailable.",
    "subscribed thread metadata is missing",
  ]);
  const retry = alert.getByRole("button", { name: "Retry" });
  await expect(retry).toHaveText("Retry");
  await expect(retry.locator("svg")).toBeVisible();
  const layout = await alert.evaluate((section) => {
    const color = (value) => {
      const probe = document.createElement("span");
      probe.style.color = value;
      document.body.append(probe);
      const computed = getComputedStyle(probe).color;
      probe.remove();
      return computed;
    };
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const body = section.parentElement.getBoundingClientRect();
    const box = section.getBoundingClientRect();
    const [heading, reason] = section.querySelectorAll("p");
    return {
      top: (box.top - body.top) / rem,
      start: (heading.getBoundingClientRect().left - box.left) / rem,
      centered: Math.abs(box.left - body.left - (body.right - box.right)) < 1,
      heading: getComputedStyle(heading).color === color("var(--text)"),
      reason: getComputedStyle(reason).color === color("var(--muted)"),
      smaller:
        parseFloat(getComputedStyle(reason).fontSize) <
        parseFloat(getComputedStyle(heading).fontSize),
    };
  });
  expect(layout).toEqual({
    top: 1.75,
    start: 1.25,
    centered: true,
    heading: true,
    reason: true,
    smaller: true,
  });
});

test(
  "a bot list that stops updating shows its reason and Retry above the rows",
  { tag: ["@desktop", "@phone"] },
  async ({ page }, testInfo) => {
    await page.goto("/bots");
    const navigator = page.locator("caffold-bot-navigator");
    const rows = navigator.locator(".open");
    await expect(rows).toHaveCount(3);
    await page.evaluate(() =>
      window.__botListSource.emitChannelError({ message: "Bot list updates stopped." }),
    );

    const alert = navigator.getByRole("alert");
    const reason = alert.locator("p");
    await expect(reason).toHaveText("Bot list updates stopped.");
    const retry = alert.getByRole("button", { name: "Retry" });
    await expect(retry).toHaveText("Retry");
    await expect(retry.locator("svg")).toBeVisible();
    await expect(rows).toHaveCount(3);
    const [text, button, title] = await Promise.all([
      reason.boundingBox(),
      retry.boundingBox(),
      rows.first().locator(".title").boundingBox(),
    ]);
    expect(button.y).toBeGreaterThanOrEqual(text.y + text.height);
    expect(title.y).toBeGreaterThanOrEqual(button.y + button.height);
    if (testInfo.project.name === "phone") expect(text.x).toBeCloseTo(title.x, 0);

    await retry.click();
    await expect(alert).toBeHidden();
    await expect(rows).toHaveCount(3);
  },
);

test(
  "a bot shows its own current plan without the private folder",
  { tag: "@all-viewports" },
  async ({ page }, testInfo) => {
    const path = task.cwdPath + "/.caffold/plans/current";
    await page.route("**/api/current-plan?*", (route) => {
      if (new URL(route.request().url()).searchParams.get("path") !== task.cwdPath)
        return route.fallback();
      return route.fulfill({
        json: {
          status: "ready",
          watchPath: path,
          plan: {
            title: "Antigravity CLI 변경사항 확인",
            completed: 2,
            total: 3,
            planDocument: { path: path + "/PLAN.md" },
            checklistDocument: { path: path + "/CHECKLIST.md" },
          },
          problems: [],
        },
      });
    });
    await page.route("**/api/file?*", (route) => {
      const file = new URL(route.request().url()).searchParams.get("path");
      if (file === path + "/PLAN.md") return route.fulfill({ json: { content: "# Review the changelog" } });
      if (file === path + "/CHECKLIST.md") return route.fulfill({ json: { content: "- [ ] Verify API compatibility" } });
      return route.fallback();
    });
    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, detail);
    const plan = page.locator("caffold-bot-detail caffold-current-plan");
    await expect(plan.locator("[data-current-plan-title]")).toHaveText("Antigravity CLI 변경사항 확인");
    await expect(plan.locator("[data-current-plan-progress]")).toHaveText("2 / 3");
    await expect(plan.locator('[title*="private"]')).toHaveCount(0);
    await expect(page.locator("caffold-bot-detail")).not.toContainText(task.cwdPath);
    await captureReviewScreenshot(page, testInfo, "bot-plan");
    await plan.locator('[data-current-plan-action="plan"]').click();
    const dialog = plan.getByRole("dialog");
    await expect(plan.getByText("Review the changelog")).toBeVisible();
    await expect(dialog.locator("header p")).toHaveText(".caffold/plans/current/PLAN.md");
    await expect(dialog.locator("header p")).not.toHaveAttribute("title", /private/);
    await captureReviewScreenshot(page, testInfo, "bot-document");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await plan.locator('[data-current-plan-action="checklist"]').click();
    await expect(plan.getByText("Verify API compatibility")).toBeVisible();
    await expect(dialog.locator("header p")).toHaveText(".caffold/plans/current/CHECKLIST.md");
    await expect(dialog.locator("header p")).not.toHaveAttribute("title", /private/);
  },
);

test("a draft belongs to its bot after switching workspace tabs", { tag: "@server-changes" }, async ({ page }) => {
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const draft = page.locator('caffold-bot-detail textarea[name="prompt"]:visible');
  await draft.fill("Check the compatibility notes");
  const tabs = page.getByRole("navigation", { name: "Workspace" });
  await tabs.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(draft).toBeHidden();
  await tabs.getByRole("button", { name: "Bots", exact: true }).click();
  await expect(page).toHaveURL(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await expect(draft).toHaveValue("Check the compatibility notes");
});

test("a bot browser removes just the accepted input request and stays with the bot", { tag: "@server-changes" }, async ({ page }) => {
  const id = "3f9c2a71-5b0e-4d8a-9c41-7e2b6d0f18a3";
  const origin = "https://releases.example";
  const request = { id, origin, status: "pending", delivery: { state: "pending" }, keypad: false };
  const path = `/bots/${botId}/browser`;
  const stream = `/api/tasks/${taskId}/browser`;
  const data = (await page.screenshot({ type: "jpeg" })).toString("base64");
  const frame = { kind: "frame", origin, data };
  const urls = [];
  let connection;
  await page.routeWebSocket(`**${stream}/stream*`, (socket) => {
    const pending = new URL(socket.url()).searchParams.get("request");
    urls.push(pending);
    connection = socket;
    socket.send(JSON.stringify({ ...frame, request: pending ? request : null }));
  });
  const applied = { ...request, status: "applied" };
  await page.route(`**${stream}/requests/${id}`, (route) => route.fulfill({ json: applied }));
  await page.goto(path + "?request=" + id);
  await emitTaskDetailBootstrap(page, { ...detail, browserPrepared: true });
  const view = page.locator("caffold-browser-view");
  await view.locator("#password").fill("fixture-only");
  await view.getByRole("button", { name: "Submit", exact: true }).click();
  await expect(view.locator("main").getByRole("status")).toHaveText("Caffold entered the password on the site.");
  await expect(page).toHaveURL(path + "?request=" + id);
  connection.send(JSON.stringify({ ...frame, request: {
    ...applied, delivery: { state: "accepted", turnId: "first", messageId: "result" },
  } }));
  await expect(page).toHaveURL(path);
  await expect.poll(() => urls).toEqual([id, null]);
  await expect(view.locator("#password")).toBeHidden();
});

test(
  "stopping a bot puts the cancelled message and its uploaded path before the draft once",
  { tag: "@all-viewports" },
  async ({ page }, testInfo) => {
    const running = {
      ...detail,
      task: {
        ...task,
        ...canonicalTaskState("active", {
          turnId: "checking",
          startedAtMs: now,
          latestTurnStatus: "inProgress",
        }),
      },
    };
    await page.route(`**/api/tasks/${taskId}`, (route) => route.fulfill({ json: running }));
    const cancelled = withAttachedFiles("Check these changes first.", [
      ".caffold/uploads/20260926-153012-a1b2/changes.md",
    ]);
    const cancelledResponse = Promise.withResolvers();
    await page.route(`**/api/tasks/${taskId}/interrupt*`, async (route) => {
      await cancelledResponse.promise;
      await route.fulfill({
        json: { ...detail, revision: 2, cancelledPrompts: [{ prompt: cancelled }] },
      });
    });
    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, running);
    const form = page.locator("caffold-bot-detail .task-follow-up-form");
    const draft = form.getByRole("textbox", { name: "Follow-up prompt" });
    await form.getByRole("button", { name: "Stop current turn", exact: true }).click();
    await draft.fill("Then review the release notes.");
    cancelledResponse.resolve();
    await expect(draft).toHaveValue(`${cancelled}\n\nThen review the release notes.`);
    await expect(form.locator(".task-composer-attachment")).toHaveCount(0);
    await captureReviewScreenshot(page, testInfo, "bot-restored");
  },
);
