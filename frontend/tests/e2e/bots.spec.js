import { expect, test } from "@playwright/test";
import { repositoryPath } from "../repository-paths.mjs";
import {
  activateActionHint,
  activateActionHintIntoPopover,
  actionHintDialog,
  enterActionHints,
  popoverActionHintDialog,
} from "./support/action-hints.js";
import { AGENT_MODELS_ROUTE, fulfillAgentModels } from "./support/agent-catalog-fixture.js";
import { waitForDialogMotion } from "./support/dialog-frame.js";
import { clippedName } from "./support/clipped-name.js";
import { setPageDisplayLocale } from "./support/display-locale.js";
import { formDialog, formDialogWindow } from "./support/form-dialog.js";
import { waitForInitialRoute } from "./support/initial-route.js";
import { installAgentCatalog } from "./support/agent-catalog-fixture.js";
import { installBrowserDefaults, mockTaskStoreStatus } from "./support/browser-defaults.js";
import { pinnedBand } from "./support/pinned-band.js";
import { mockRunHistory } from "./support/schedule-days-fixture.js";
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

// Keep the workspace fixture in control across navigations and reloads.
test.use({ serviceWorkers: "block" });

const botId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d91";
const workspaceId = "workspace-1";

function grouped(rows) {
  return [{
    workspaceId,
    name: "Office",
    bots: rows.map((row) => ({ ...row, workspaceId })),
  }];
}

const taskId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d93";
const now = Date.now() - 60_000;
const task = {
  botId,
  taskId,
  ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  title: "📡 CLI 업데이트 확인",
  cwd: "data/workspaces/private",
  cwdPath: "data/workspaces/private",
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
    { ...activeListTask(task), botId },
    {
      ...task,
      botId: "review-bot",
      taskId: "review",
      title: "🔎 코드 리뷰",
      ...canonicalTaskState("active"),
    },
    {
      ...task,
      botId: "notes-bot",
      taskId: "notes",
      title: "🗂️ 프로젝트 기록",
      unseen: true,
    },
  ];
  await page.route(/\/api\/workspaces(?:\?|$)/, (route) => route.fulfill({ json: grouped(bots) }));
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

    await list.getByRole("button", { name: "봇 목록 동작" }).click();
    await captureReviewScreenshot(page, testInfo, "bot-actions");
    await list.getByRole("button", { name: "봇 순서 변경", exact: true }).click();
    await list.locator(".members .handle").first().press("ArrowDown");
    await expect(list.locator(".members .row").nth(1)).toContainText(task.title);
    await expect(list.locator(".handle").nth(1)).toBeEnabled();
    await captureReviewScreenshot(page, testInfo, "bot-order");
    await list.getByRole("button", { name: "봇 순서 변경 마치기" }).click();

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
    await expect(header.getByRole("dialog")).toBeFocused();
    await header.getByRole("button", { name: "취소" }).click();
    await expect(header.getByRole("button", { name: "봇 정보" })).toBeFocused();
    await expect(header.getByRole("dialog")).toBeHidden();
  },
);

test(
  "a new bot shows three examples below the composer before creation",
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
    const list = page.locator("caffold-bot-navigator");
    const newBot = page.locator("caffold-bot-new:visible");
    const workspace = newBot.locator(".bot-new-workspace");
    const composer = workspace.locator("caffold-composer");
    const examples = workspace.locator(".bot-examples");

    await page.goto("/bots");
    await waitForInitialRoute(page);
    await list.getByRole("button", { name: "봇 목록 동작" }).click();
    await list.getByRole("button", { name: "새 봇", exact: true }).click();
    await expect(page).toHaveURL("/bots/new");
    await expect(newBot.getByRole("heading", { name: "새 봇" })).toBeVisible();
    await expect(newBot.locator("caffold-task-directory-field")).toHaveCount(0);
    await expect(composer).toBeVisible();
    expect(created).toBe(false);

    await expect(examples.getByRole("heading", { name: "이런 일을 맡길 수 있어요" })).toBeVisible();
    await expect(examples.locator("p:visible")).toHaveText([
      "지금 진행 중인 작업을 살펴보고 내가 확인하거나 결정해야 할 일이 있는지 알려줘.",
      "프로젝트별로 진행 중인 일을 보드에 정리하고, 서로 연결된 작업도 표시해 줘.",
      "매주 월요일 오전 10시에 내가 쓰는 개발 도구들의 업데이트를 확인하고 중요한 변화만 알려줘.",
    ]);

    await page.evaluate(() => document.fonts.ready);
    const inputBox = await composer.boundingBox();
    const examplesBox = await examples.boundingBox();
    expect(examplesBox.y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height);
    expect(await workspace.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await examples.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    // The examples start where the Composer's text does, inside its border.
    const promptStart = await composer.locator('textarea[name="prompt"]').evaluate(
      el => el.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(el).paddingLeft),
    );
    const headingBox = await examples.locator("h3").boundingBox();
    expect(Math.abs(promptStart - headingBox.x)).toBeLessThanOrEqual(1.25);
    await captureReviewScreenshot(page, testInfo, "bot-new");
  },
);

test("a bot applies a direct setting without sending or losing the draft", { tag: ["@server-changes", "@webkit"] }, async ({ page }, testInfo) => {
  const changes = [];
  const prompts = [];
  const initial = { model: "gpt-5.6-sol", effort: "low", speed: "default" };
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const opened = { ...detail, provider: "codex", model: initial.model, reasoningEffort: initial.effort, speed: initial.speed };
  await page.route(`**/api/tasks/${taskId}`, (route) => route.fulfill({ json: opened }));
  await page.route(`**/api/tasks/${taskId}/settings`, async (route) => {
    expect(route.request().method()).toBe("PATCH");
    changes.push(route.request().postDataJSON());
    if (changes.length > 1) {
      return route.fulfill({ status: 502, json: { error: { message: "Setting refused" } } });
    }
    await pending;
    return route.fulfill({ json: { revision: 2, settings: { ...initial, effort: "high" } } });
  });
  await page.route(`**/api/tasks/${taskId}/prompts`, (route) => {
    prompts.push(route.request().postDataJSON());
    return route.fulfill({ json: { taskId, turnId: "real", userMessageId: "real", steered: false } });
  });
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, opened);
  const composer = page.locator("caffold-composer:visible");
  const draft = composer.locator('textarea[name="prompt"]');
  const trigger = composer.locator(".task-model-button");
  await draft.fill("Kept");
  await expect(trigger).toContainText("low");
  await trigger.click();
  await expect(composer.locator('[data-effort="high"]')).toBeVisible();
  expect(changes).toHaveLength(0);
  await composer.locator('[data-effort="high"]').click();
  await expect.poll(() => changes.length).toBe(1);
  expect(changes[0]).toEqual({ bot: { botId, workspaceId }, change: { effort: "high" } });
  await draft.fill("Kept while saving");
  await draft.press("Enter");
  expect(prompts).toHaveLength(0);
  release();
  await expect(trigger).toContainText("high");
  await expect(draft).toBeFocused();
  await trigger.click();
  await composer.locator('[data-effort="low"]').click();
  await expect(composer).toContainText("Setting refused");
  await expect(trigger).toContainText("high");
  await expect(draft).toHaveValue("Kept while saving");
  await captureReviewScreenshot(page, testInfo, "bot-setting-error");
  expect(prompts).toHaveLength(0);
  await draft.press("Enter");
  await expect.poll(() => prompts.length).toBe(1);
  expect(prompts[0].expected).toEqual({ ...initial, effort: "high" });
  expect(prompts[0].effort).toBe("high");
  expect(changes).toHaveLength(2);
});

test("a bot changes model, speed and permission and keeps a newer window's selection", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await installAgentCatalog(page);
  const changes = [];
  let release;
  const earlyFrame = new Promise((resolve) => { release = resolve; });
  let settings = { model: "gpt-5.6-sol", effort: "low", speed: "priority", permissionMode: "approveForMe" };
  const opened = { ...detail, provider: "codex", ...settings, reasoningEffort: settings.effort };
  await page.route(`**/api/tasks/${taskId}`, (route) => route.fulfill({ json: opened }));
  await page.route(`**/api/tasks/${taskId}/settings`, async (route) => {
    const { bot, change } = route.request().postDataJSON();
    expect(bot).toEqual({ botId, workspaceId });
    changes.push(change);
    settings = { ...settings, ...change, ...(change.model && { speed: "default", effort: "medium" }) };
    if (change.permissionMode) {
      await page.evaluate((state) => window.__caffoldTaskSse.source(state.taskId).emit("task-state", state),
        { ...opened, ...settings, revision: 8, reasoningEffort: "max" });
      await earlyFrame;
    }
    return route.fulfill({ json: { revision: 1 + changes.length, settings } });
  });
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, opened);
  const composer = page.locator("caffold-composer:visible");
  const model = composer.locator(".task-model-button");
  const permission = composer.locator(".task-permission-button");
  await expect(permission).toHaveAttribute("title", "Approve for me");
  await model.click();
  await composer.locator('[data-model="gpt-5.6-sol"]').click();
  expect(changes).toEqual([]);
  await composer.locator('[data-model="gpt-6-astra"]').click();
  await expect(model).toContainText("medium");
  await model.click();
  await captureReviewScreenshot(page, testInfo, "bot-model");
  await composer.locator('[data-speed="priority"]').click();
  await expect(model).toHaveAttribute("title", /Fast/);
  await permission.click();
  await composer.locator('[data-permission-mode="askForApproval"]').click();
  await expect(model).toContainText("max");
  release();
  await expect(permission).toBeEnabled();
  await expect(permission).toHaveAttribute("title", "Ask for approval");
  await expect(model).toContainText("max");
  expect(changes).toEqual([{ model: "gpt-6-astra" }, { speed: "priority" }, { permissionMode: "askForApproval" }]);
});

test("a bot without a saved depth shows the localized default while its picker is open", { tag: ["@server-steady", "@webkit"] }, async ({ page }) => {
  await installAgentCatalog(page);
  const opened = { ...detail, provider: "claude", model: "opus[1m]", speed: "default" };
  const changes = [];
  await page.route(`**/api/tasks/${taskId}`, (route) => route.fulfill({ json: opened }));
  await page.route(`**/api/tasks/${taskId}/settings`, (route) => {
    changes.push(route.request().postDataJSON());
    return route.abort();
  });
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, opened);
  const composer = page.locator("caffold-composer:visible");
  const button = composer.locator(".task-model-button");
  const menu = composer.locator(".task-model-popover");
  await expect(button).toContainText("Default");
  await button.focus();
  await page.keyboard.press("Enter");
  const labels = {
    en: "Default", ko: "기본", ja: "デフォルト", es: "Predeterminado", "zh-Hans": "默认",
    "zh-Hant": "預設", pt: "Padrão", fr: "Par défaut", de: "Standard", it: "Predefinito",
    ru: "По умолчанию", ar: "افتراضي",
  };
  for (const [locale, label] of Object.entries(labels)) {
    await setPageDisplayLocale(page, locale);
    await expect(menu).toBeVisible();
    await expect(button).toContainText(label);
    await expect(button).toHaveAttribute("title", new RegExp(label));
    await expect(button).toHaveAccessibleName(/.+/);
    await expect(menu.locator('[data-effort][aria-pressed="true"]')).toHaveCount(0);
  }
  await expect(menu).toHaveCSS("direction", "rtl");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();
  expect(changes).toEqual([]);
});

test("sending from a stale bot view restores the draft and reads the new choice without resending", { tag: "@server-changes" }, async ({ page }) => {
  const opened = { ...detail, provider: "codex", model: "gpt-5.6-sol", reasoningEffort: "low", speed: "default" };
  const prompts = [];
  await page.route(`**/api/tasks/${taskId}`, (route) => route.fulfill({
    json: prompts.length ? { ...opened, revision: 4, reasoningEffort: "high" } : opened,
  }));
  await page.route(`**/api/tasks/${taskId}/prompts`, (route) => {
    prompts.push(route.request().postDataJSON());
    return route.fulfill({
      status: 409,
      json: { error: { code: "task_settings_changed", message: "Check the new settings." } },
    });
  });
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, opened);
  const composer = page.locator("caffold-composer:visible");
  const draft = composer.locator('textarea[name="prompt"]');
  await expect(composer.locator(".task-model-button")).toContainText("low");
  await draft.fill("Read this after the change");
  await draft.press("Enter");
  await expect(composer).toContainText("Check the new settings.");
  await expect(composer.locator(".task-model-button")).toContainText("high");
  await expect(draft).toHaveValue("Read this after the change");
  expect(prompts).toHaveLength(1);
  expect(prompts[0].expected.effort).toBe("low");
});

test("the first message creates one bot and goes to that conversation", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const creations = [];
  const prompts = [];
  await page.route("**/api/bots", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    creations.push(route.request().postDataJSON());
    return route.fulfill({ json: { workspaceId, detail: { ...detail, events: [] } } });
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
  const sent = await routeTaskUploads(page);
  const newBot = page.locator("caffold-bot-new");
  const prompt = newBot.locator('textarea[name="prompt"]');
  const examples = newBot.locator(".bot-examples");

  await page.goto("/bots/new");
  await prompt.fill("Track Antigravity releases");
  await expect(examples).toBeVisible();

  await newBot.locator("input[data-composer-file-input]").setInputFiles({
    name: "changes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("sample change"),
  });
  await expect(newBot.getByTitle("changes.txt")).toBeVisible();
  await expect(examples).toBeVisible();

  await prompt.press("Enter");
  await expect(page).toHaveURL(`/bots/${botId}`);
  await expect(examples).toBeHidden();
  await expect(page.locator("caffold-bot-header")).toBeVisible();

  expect(creations).toHaveLength(1);
  expect(creations[0]).toMatchObject({
    titleSource: "Track Antigravity releases",
    workspaceId,
  });
  expect(creations[0]).not.toHaveProperty("cwd");
  expect(creations[0]).not.toHaveProperty("bot");

  await expect.poll(() => prompts.length).toBe(1);
  expect(sent.uploads).toHaveLength(1);
  expect(sent.uploads[0].taskId).toBe(taskId);
  expect(prompts[0].prompt).toBe(withAttachedFiles("Track Antigravity releases", [sent.uploads[0].path]));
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
  await list.getByRole("button", { name: "Bot list actions" }).click();
  await list.getByRole("button", { name: "Reorder bots", exact: true }).click();
  await expect(list.locator(".group .handle, .section-open")).toHaveCount(0);
  await expect(list.locator(".group button[aria-expanded]")).toBeVisible();
  await expect(list.getByRole("button", { name: "Finish reordering bots" })).toHaveAttribute("aria-pressed", "true");
  await list.locator(".members .handle").first().press("ArrowDown");
  await expect(list.locator(".members .row").nth(1)).toContainText(task.title);
  await expect(list.locator(".row[aria-current=page]")).toContainText(task.title);
  await expect(list.locator(".members .handle").nth(1)).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(list.getByRole("button", { name: "Bot list actions" })).toBeFocused();
  await expect(list.locator(".open[aria-current=page]")).toContainText(task.title);
  await expect(prompt).toHaveValue("확인 중인 초안");
  await expect(page).toHaveURL(`/bots/${botId}`);
});

test("a long bot name leaves room for controls and is readable in RTL", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const title = "🔍 " + "مراجعة تغييرات أدوات التطوير ".repeat(9).trim();
  const long = { ...detail, task: { ...task, title } };
  await page.route("**/api/workspaces", (route) => route.fulfill({ json: grouped([{ ...activeListTask(long.task), botId }]) }));
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({
      json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
    }),
  );

  await page.goto("/bots");
  const list = page.locator("caffold-bot-navigator");
  const name = list.locator("section .title");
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
  await page.route("**/api/workspaces", (route) => route.fulfill({ json: [] }));
  await page.goto("/bots");
  await waitForInitialRoute(page);
  const list = page.locator("caffold-bot-navigator");
  await expect(list.locator(".open")).toHaveCount(0);
  await list.getByRole("button", { name: "Bot list actions" }).click();
  await list.getByRole("button", { name: "New bot", exact: true }).click();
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
  await waitForInitialRoute(page);
  const list = page.locator("caffold-bot-navigator");
  await list.getByRole("button", { name: "Bot list actions" }).click();
  await list.getByRole("button", { name: "Reorder bots", exact: true }).click();
  const rows = list.locator(".members .row");
  await list
    .locator(".members .handle")
    .first()
    .dragTo(rows.last(), { targetPosition: { x: 40, y: 29 } });
  await expect(rows.last()).toContainText(task.title);
  await page.reload();
  await expect(rows.last()).toContainText(task.title);
  await expect(rows.first()).toContainText("코드 리뷰");
});

test("a long workspace name wraps below the Bot ID's whole Copy target", { tag: ["@foldable", "@phone"] }, async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const [workspace] = grouped([{ ...activeListTask(task), botId }]);
  workspace.name = "Product planning, release checks and website improvements for foldables and phones";
  await page.route(/\/api\/workspaces(?:\?|$)/, (route) => route.fulfill({ json: [workspace] }));
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const header = page.locator("caffold-bot-header");
  await header.getByRole("button", { name: "Bot details" }).tap();

  const copy = header.getByRole("button", { name: "Copy Bot ID" });
  const target = await copy.boundingBox();
  const name = header.locator(".workspace-value");
  const text = await name.boundingBox();
  const lineHeight = await name.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight));
  expect(target.height).toBeGreaterThanOrEqual(40);
  expect(text.height).toBeGreaterThan(1.5 * lineHeight);
  expect(text.y).toBeGreaterThanOrEqual(target.y + target.height);

  await copy.tap({ position: { x: target.width / 2, y: target.height - 1 } });
  await expect(header.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(botId);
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
  const move = header.getByRole("button", { name: "Move bot" });
  const browser = header.getByRole("link", { name: "View browser" });
  expect(await gap(move, browser)).toBe(0);
  await browser.click();
  await expect(page).toHaveURL(`/bots/${botId}/browser`);
});

async function gap(upper, lower) {
  const above = await upper.boundingBox();
  const below = await lower.boundingBox();
  return below.y - above.y - above.height;
}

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

test("a subscribed Task shows what it is doing over an unseen finish, and awaiting recovery over both", { tag: "@server-changes" }, async ({ page }) => {
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const row = activeListTask({ ...worker, unseen: true });
  const publish = (state) =>
    publishSubscriptions(page, {
      botId,
      sections: [{ id: "code", name: "Caffold", tasks: [{ ...row, ...state }] }],
      unsectioned: [{ ...row, taskId: "unplaced", title: "Unplaced", ...canonicalTaskState("active") }],
    });
  await publish(canonicalTaskState("active"));
  const header = page.locator("caffold-bot-header");
  await header.locator('[popovertarget="tasks"]').click();
  const [placed, unplaced] = [0, 1].map((n) => header.locator("#tasks section > button").nth(n));
  const status = placed.locator("caffold-conversation-status-chip");
  const unseen = placed.locator(".task-unseen");

  await expect(status).toHaveAttribute("data-status", "running");
  await expect(unseen).toHaveCount(0);
  await expect(unplaced.locator(".task-recovery")).toBeVisible();
  await expect(unplaced.locator("caffold-conversation-status-chip, .task-unseen")).toHaveCount(0);

  await publish({ backgroundWork: true });
  await expect(status).toHaveAttribute("data-status", "background");
  await expect(unseen).toHaveCount(0);

  await publish({});
  await expect(unseen).toBeVisible();
  await expect(status).toHaveCount(0);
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

test("the subscribed Tasks heading stays put as rows scroll under it, clear of Tab and hints", { tag: ["@server-steady", "@webkit"] }, async ({ page, browserName }) => {
  const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await setPageDisplayLocale(page, "ko");
  const list = subscriptions();
  const tasks = list.sections[1].tasks;
  for (let i = 1; i <= 20; i++) {
    tasks.push({ ...tasks[0], taskId: "older-" + i, title: `이전 검토 ${i}` });
  }
  await publishSubscriptions(page, list);
  const header = page.locator("caffold-bot-header");
  const opener = header.locator('[popovertarget="tasks"]');
  const popup = header.locator("#tasks");
  const band = popup.locator(".heading");
  const rows = popup.locator("section > button");
  await opener.press("Enter");
  await expect(rows).toHaveCount(25);

  const rest = await pinnedBand(band);
  expect(rest.covers).toBe(true);
  await popup.evaluate((el) => (el.scrollTop = el.scrollHeight));
  expect(await pinnedBand(band)).toEqual(rest);

  // Tab back to a row the heading partly covers brings it out below.
  await popup.evaluate((el) => {
    const bottom = el.querySelector(".heading").getBoundingClientRect().bottom;
    const row = el.querySelectorAll("section > button")[6].getBoundingClientRect();
    el.scrollTop += row.top - bottom + 10;
  });
  await rows.nth(7).focus();
  await page.keyboard.press(`Shift+${tab}`);
  await expect(rows.nth(6)).toBeFocused();
  const heading = await band.boundingBox();
  expect((await rows.nth(6).boundingBox()).y).toBeGreaterThan(heading.y + heading.height);

  // A row with its middle behind the heading takes no hint.
  await popup.evaluate((el) => {
    const bottom = el.querySelector(".heading").getBoundingClientRect().bottom;
    const row = el.querySelectorAll("section > button")[6].getBoundingClientRect();
    el.scrollTop += row.top - bottom + row.height * 0.75;
  });
  await page.keyboard.press("f");
  const hints = popoverActionHintDialog(page);
  await expect(hints.getByRole("button", { name: / — 작업 열기: 이전 검토 3$/ })).toBeVisible();
  await expect(hints.getByRole("button", { name: / — 작업 열기: 이전 검토 2$/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(hints).toBeHidden();
  await expect(popup).toBeHidden();
  await expect(opener).toBeFocused();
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

test("voice call inputs lead back to their transcript and the original message", { tag: ["@all-viewports", "@webkit"] }, async ({
  page,
}, info) => {
  const callId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d88";
  const call = {
    botId,
    callId,
    voiceProvider: "google",
    voiceModel: "gemini-live-1",
    voiceName: "Puck",
    createdAt: now,
    connectedAt: now + 1000,
    endedAt: now + 54000,
    result: "completed",
    summary: "사용량 표시 수정은 기존 작업의 회신을 기다리기로 했습니다.",
  };
  const lines = [
    { speaker: "user", text: "어제 맡긴 수정은 어떻게 됐어?" },
    { speaker: "bot", text: "기존 작업에서 확인 중이에요. 회신이 오면 채팅에 남길게요." },
  ];
  await page.route(`**/api/calls/${callId}`, (route) =>
    route.fulfill({ json: { call, lines } }),
  );
  await page.goto(`/bots/${botId}`);

  const events = [...detail.events];
  for (const [index, kind] of ["prepare", "delegate", "approvals", "end"].entries()) {
    const turnId = "voice-" + kind;
    const at = 4000 + index * 3000;
    const header = 'type = "voice-call"\ncallId = "' + callId + '"\nkind = "' + kind + '"';
    events.push(event(turnId, "user_message", at, {
      turnId,
      text: "Continue the original conversation.",
      sentByAgent: { type: "voice-call", callId, kind, header },
    }));
    if (kind === "delegate") {
      events.push(event(turnId + "-result", "assistant_message", at + 1000, {
        turnId,
        phase: "final",
        text: "사용량 표시 수정은 이미 맡겼어요. 새 작업을 만들지 않고 기존 회신을 기다릴게요.",
      }));
    }
    events.push(event(turnId + "-end", "turn_completed", at + 2000, { turnId, status: "completed" }));
  }
  await emitTaskDetailBootstrap(page, { ...detail, events });
  await setPageDisplayLocale(page, "ko");

  const links = page.locator("caffold-user-message .call-link");
  await expect(links).toHaveCount(2);
  await expect(page.locator("caffold-user-message").filter({ hasText: "음성 대화 중 위임" })).toBeVisible();
  await captureReviewScreenshot(page, info, "voice-chat");

  await links.last().click();
  const panel = page.locator("caffold-voice-chat caffold-content-dialog");
  await expect(panel.locator(".lines p")).toHaveCount(2);
  await captureReviewScreenshot(page, info, "voice-from-chat");
  await page.keyboard.press("Escape");

  const sources = page.locator("caffold-user-message").getByRole("button", { name: "음성 대화", exact: true });
  await sources.last().click();
  await expect(page.locator("caffold-agent-message-dialog pre")).toContainText(callId);
  await page.keyboard.press("Escape");

  await page.route(`**/api/calls/${callId}`, (route) => route.fulfill({ status: 404, json: {} }));
  await links.first().click();
  await expect(page.getByText("통화 기록을 찾을 수 없습니다.")).toBeVisible();
  await page.keyboard.press("Escape");

  const header = page.locator("caffold-bot-header");
  await header.getByRole("button", { name: "봇 정보" }).click();
  const dial = header.getByRole("button", { name: "통화 걸기" });
  await expect(dial).toBeVisible();
  await expect(dial).toHaveAccessibleDescription("이 봇과 나누던 대화를 음성으로 이어갑니다.");
  await captureReviewScreenshot(page, info, "voice-bot-menu");
});

test("voice call inputs show cancellation in the same preparation turn", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  const callId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d88";
  const turnId = "prepare-call";
  const events = [...detail.events];
  for (const [i, kind] of ["prepare", "cancel"].entries()) {
    const header = `type = "voice-call"\ncallId = "${callId}"\nkind = "${kind}"`;
    events.push(event(kind, "user_message", 4000 + i * 1000, {
      turnId,
      text: i ? "The user canceled this call." : "Prepare context.",
      sentByAgent: { type: "voice-call", callId, kind, header },
    }));
  }
  events.push(event("done", "turn_completed", 6000, { turnId, status: "completed" }));
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, { ...detail, events });
  await setPageDisplayLocale(page, "ko");
  await page.locator("caffold-work-details > details > summary").click();
  const message = page.locator("caffold-work-details caffold-user-message");
  await expect(message.locator(".call-link")).toHaveText("발신을 취소했습니다");
  await message.getByRole("button", { name: "음성 대화", exact: true }).click();
  const dialog = page.locator("caffold-agent-message-dialog");
  await expect(dialog.locator("pre")).toContainText('kind = "cancel"');
  await setPageDisplayLocale(page, "en");
  await expect(dialog).toContainText("Voice call canceled");
  await page.keyboard.press("Escape");
  await expect(message.locator(".call-link")).toHaveText("Voice call canceled");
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

test("a Bot can open a web preview forwarded from a Task with Enter or an Action Hint", { tag: ["@server-steady", "@webkit"] }, async ({ page, context }) => {
  const previewId = "7d3ec596-5133-4540-bb4b-6ca281834ccb";
  const href = `/previews/${previewId}/#today`;
  const remote = { state: "ready", url: "https://studio.example.ts.net:8459" };
  const url = `${remote.url}/${previewId}/`;
  const row = { previewId, url, title: "Calendar", description: "" };
  const preview = {
    ...detail,
    events: [event("answer", "assistant_message", 2000, {
      phase: "final", text: `[Calendar](${href})`,
    })],
  };
  await page.route(`**/api/tasks/${taskId}`, (route) => route.fulfill({ json: preview }));
  await context.route("**/api/previews", (route) => route.fulfill({
    json: {
      server: { localUrl: "http://127.0.0.1:5241", remote },
      groups: [{ kind: "task", id: "other-task", name: "Planner", items: [row] }],
    },
  }));
  await context.route(url, (route) => route.fulfill({ contentType: "text/html", body: '<p id="today">Today</p>' }));
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, preview);

  const link = page.locator("caffold-bot-detail caffold-markdown").getByRole("link", { name: "Calendar" });
  await expect(link).toHaveAttribute("href", `${url}#today`);
  const opened = page.waitForEvent("popup");
  await link.press("Enter");
  const byEnter = await opened;
  await expect(byEnter).toHaveURL(`${url}#today`);
  await byEnter.close();

  const hinted = page.waitForEvent("popup");
  await activateActionHint(page, "Open Calendar in a new tab");
  const byHint = await hinted;
  await expect(byHint).toHaveURL(`${url}#today`);
  await byHint.close();
  await expect(page).toHaveURL(`/bots/${botId}`);
  await expect(link).toBeVisible();
});

test("Bot messages drawn together share the web preview catalog", { tag: "@server-steady" }, async ({ page }) => {
  const answers = {
    ...detail,
    events: ["first", "second"].map((id, index) =>
      event(id, "assistant_message", 1000 + index, {
        phase: "final", turnId: id, text: `[${id}](/previews/draft/#${id})`,
      }),
    ),
  };
  const url = "http://localhost:5241/draft/";
  const row = { previewId: "draft", url, title: "Draft", description: "" };
  const groups = [{ kind: "bot", id: botId, name: "Planner", items: [row] }];
  let reads = 0;
  await page.route(`**/api/tasks/${taskId}`, (route) => route.fulfill({ json: answers }));
  await page.route("**/api/previews", (route) => {
    reads++;
    return route.fulfill({ json: { groups } });
  });
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, answers);

  const messages = page.locator("caffold-bot-detail caffold-markdown");
  await expect(messages.getByRole("link", { name: "first" })).toHaveAttribute("href", url + "#first");
  await expect(messages.getByRole("link", { name: "second" })).toHaveAttribute("href", url + "#second");
  expect(reads).toBe(1);
});

test("a Bot previews its local picture and follows a linked picture in the same tab", { tag: ["@server-changes", "@webkit"] }, async ({ page, context }) => {
  const image = encodeURI(repositoryPath("frontend/tests/e2e/fixtures/home", "preview-image.svg")).replaceAll("(", "%28").replaceAll(")", "%29");
  const pictured = {
    ...detail,
    events: [
      event("answer", "assistant_message", 2000, {
        phase: "final",
        text: [
          `![Sketch](${image})`,
          `[![Worker](${image})](/tasks/worker)`,
          "![Unqualified](../../../preview-image.svg)",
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
  await expect(bot.getByRole("button", { name: "Preview Unqualified" })).toHaveCount(0);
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
    return route.fulfill({ json: { workspaceId, detail: { ...detail, events: [] } } });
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
    const section = page.locator(".task-repository-header").first();
    const groupStyle = ["height", "padding", "columnGap", "gridTemplateColumns"];
    const sectionLook = await appearance(section, groupStyle);
    const hitArea = ["position", "width", "height", "padding", "gap", "gridTemplateColumns"];
    const sectionHit = await appearance(section.locator(".task-repository-select"), hitArea);
    const sectionPlus = await appearance(section.locator(".section-open"), button);
    const sectionTitle = await appearance(section.locator(".task-repository-label"), type);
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
    const location = taskPopover.locator(".task-detail-location");
    const taskIdRow = taskPopover.locator(".task-detail-meta-line");
    const aboveRows = await gap(taskPopover.locator(".task-detail-popover-head"), location);
    const betweenRows = await gap(location, taskIdRow);
    const beforeActions = await gap(taskIdRow, taskPopover.locator("hr").first());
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
    expect(await appearance(list.locator(".group"), groupStyle)).toEqual(sectionLook);
    expect(await appearance(list.locator(".group-start"), hitArea)).toEqual(sectionHit);
    expect(await appearance(list.locator(".section-open"), button)).toEqual(sectionPlus);
    expect(await appearance(list.locator(".workspace"), type)).toEqual(sectionTitle);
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
    expect(await appearance(info.locator(".title").first(), type)).toEqual(heading);
    expect(await appearance(info.locator(".id-value"), type)).toEqual(id);
    const botIdRow = info.locator(".identity").first();
    const workspaceRow = info.locator(".identity").last();
    expect(await gap(info.locator(".name"), botIdRow)).toBeCloseTo(aboveRows, 1);
    expect(await gap(botIdRow, workspaceRow)).toBeCloseTo(betweenRows, 1);
    expect(await gap(workspaceRow, info.locator("hr").first())).toBeCloseTo(beforeActions, 1);
    const workspaceText = await workspaceRow.locator(".workspace-value").boundingBox();
    expect((await workspaceRow.boundingBox()).height).toBeCloseTo(workspaceText.height, 1);

    const move = info.getByRole("button", { name: "Move bot", exact: true });
    const remove = info.getByRole("button", { name: "Delete bot", exact: true });
    for (const button of [move, remove]) {
      expect(await appearance(button, action)).toEqual(archive);
      expect(await appearance(button.locator(".description"), type)).toEqual(description);
    }
    await captureReviewScreenshot(page, testInfo, "bot-info-large-dark");

    await remove.click();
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
  await expect(formDialogWindow(dialog)).toBeFocused();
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
  await waitForInitialRoute(page);
  const list = page.locator("caffold-bot-navigator");
  await list.getByRole("button", { name: "Bot list actions" }).tap();
  await list.getByRole("button", { name: "Reorder bots", exact: true }).tap();
  const rows = list.locator(".members .row");
  const grip = rows.first().locator(".handle");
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
  const move = info.getByRole("button", { name: "봇 이동", exact: true });
  await expect(move).toBeDisabled();
  await expect(move).toHaveAccessibleDescription("이 봇을 다른 워크스페이스로 옮깁니다.");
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
        return route.fulfill({ json: { workspaceId, detail: target } });
      }
      return route.fallback();
    });
    await page.route("**/api/workspaces", (route) => {
      const rows = creations.length ? [target.task, source.task] : [source.task];
      return route.fulfill({ json: grouped(rows) });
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
    expect(creations[0]).toMatchObject({ workspaceId, sourceBotId: botId });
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
    // setContent can finish before Chromium has a frame to capture.
    await site.waitForFunction(() => performance.getEntriesByType("paint").length > 0);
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

test("a bot row shows what its conversation is doing over an unseen reply", { tag: "@server-changes" }, async ({ page }) => {
  await page.goto("/bots");
  const notes = { ...task, botId: "notes-bot", taskId: "notes", title: "🗂️ 프로젝트 기록", unseen: true };
  const row = page.locator("caffold-bot-navigator .open").filter({ hasText: notes.title });
  const status = row.locator("caffold-conversation-status-chip");
  const unseen = row.locator(".task-unseen-complete");
  const publish = (state) =>
    page.evaluate((rows) => window.__botListSource.emit("bot-list-snapshot", rows), grouped([{ ...notes, ...state }]));
  await expect(unseen).toBeVisible();
  await page.waitForFunction(() => window.__botListSource?.readyState === 1);

  await publish(canonicalTaskState("active", { activeFlags: ["waitingOnUserInput"] }));
  await expect(status).toHaveAttribute("data-status", "waiting_on_user_input");
  await expect(unseen).toHaveCount(0);

  await publish({ backgroundWork: true });
  await expect(status).toHaveAttribute("data-status", "background");
  await expect(unseen).toHaveCount(0);

  await publish({});
  await expect(unseen).toBeVisible();
  await expect(status).toHaveCount(0);
});

test("a bot list update preserves the draft and a deleted bot cannot be opened", { tag: "@server-changes" }, async ({ page }) => {
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const draft = page.locator('caffold-bot-detail textarea[name="prompt"]:visible');
  await draft.fill("An unsent follow-up");

  await page.evaluate((rows) => {
    window.__botListSource.emit("bot-list-snapshot", rows);
  }, grouped([{ ...task, title: "Daily changes" }]));
  await expect(page.locator("caffold-bot-navigator .open")).toContainText("Daily changes");
  await expect(draft).toHaveValue("An unsent follow-up");

  await page.evaluate(() => window.__botListSource.emit("bot-list-snapshot", []));
  const missing = page.locator("caffold-bot-detail").getByRole("status").locator("h3");
  await expect(missing).toHaveText("Bot not found");
  await expect(draft).toBeHidden();
  await page.route("**/api/workspaces", (route) => route.fulfill({ json: [] }));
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

test("a long Bot name keeps its beginning in the list and header, whichever way it reads", { tag: "@server-steady" }, async ({ page }) => {
  for (const [locale, title] of [
    ["ar", "릴리스 준비와 화면 검토 ".repeat(12).trim()],
    ["en", "مراجعة الإصدار القادم ".repeat(12).trim()],
  ]) {
    await page.route(/\/api\/workspaces(?:\?|$)/, (route) =>
      route.fulfill({ json: grouped([{ ...activeListTask({ ...task, title }), botId }]) }),
    );
    await page.goto(`/bots/${botId}`);
    await setPageDisplayLocale(page, locale);
    const row = page.locator("caffold-bot-navigator .row").filter({ hasText: title }).locator(".title");
    const heading = page.locator("caffold-bot-header header > h2 > bdi");
    for (const name of [row, heading]) {
      await expect(name).toHaveText(title);
      expect(await clippedName(name), locale).toEqual({ cut: true, startsInView: true });
    }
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

test("Escape leaves the Bot composer with its draft once the command menu and composition let go", { tag: ["@server-steady", "@webkit"] }, async ({ page }) => {
  const withCommands = {
    ...detail,
    commands: [{ name: "compact", description: "Free up context", argumentHint: null }],
  };
  await page.route(new RegExp(`/api/tasks/${taskId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: withCommands }),
  );
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, withCommands);
  const prompt = page.locator('caffold-bot-detail textarea[name="prompt"]:visible');
  const menu = page.locator("caffold-bot-detail caffold-command-menu");
  const surface = page.locator(".task-workspace-surface");

  await prompt.focus();
  await page.keyboard.press("Escape");
  await expect(surface).toBeFocused();
  await expect(prompt).toHaveValue("");

  await prompt.focus();
  await page.keyboard.type("Check the f");
  await expect(prompt).toHaveValue("Check the f");
  await page.keyboard.press("Escape");
  await expect(surface).toBeFocused();
  await expect(prompt).toHaveValue("Check the f");

  await prompt.fill("/c");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(prompt).toBeFocused();

  await prompt.evaluate((textarea) => {
    textarea.dispatchEvent(new CompositionEvent("compositionstart", {
      bubbles: true,
      composed: true,
      data: "ㅎ",
    }));
    textarea.dispatchEvent(new KeyboardEvent("keydown", {
      bubbles: true,
      composed: true,
      cancelable: true,
      code: "Escape",
      isComposing: true,
      key: "Escape",
    }));
  });
  await expect(prompt).toBeFocused();
  await prompt.evaluate((textarea) => {
    textarea.dispatchEvent(new CompositionEvent("compositionend", {
      bubbles: true,
      composed: true,
      data: "ㅎ",
    }));
  });
  await page.keyboard.press("Escape");
  await expect(surface).toBeFocused();
  await expect(prompt).toHaveValue("/c");
  await expect(page).toHaveURL(`/bots/${botId}`);
});

test("Escape leaves the new Bot composer with its draft", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/bots/new");
  const prompt = page.locator('caffold-bot-new textarea[name="prompt"]');
  await prompt.fill("Track Antigravity releases");
  await page.keyboard.press("Escape");
  await expect(page.locator(".task-workspace-surface")).toBeFocused();
  await expect(prompt).toHaveValue("Track Antigravity releases");
  await expect(page).toHaveURL("/bots/new");
});

test("a bot browser removes just the accepted input request and stays with the bot", { tag: "@server-changes" }, async ({ page }) => {
  const id = "3f9c2a71-5b0e-4d8a-9c41-7e2b6d0f18a3";
  const origin = "https://releases.example";
  const request = { id, origin, status: "pending", delivery: { state: "pending" }, keypad: false };
  const path = `/bots/${botId}/browser`;
  const stream = `/api/tasks/${taskId}/browser`;
  const data = await page.evaluate(() =>
    document.createElement("canvas").toDataURL("image/jpeg").split(",")[1],
  );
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

const HISTORY_NOW = new Date("2026-12-16T23:00:00+09:00");

function schedules(zone = "Asia/Seoul") {
  const days = ["MO", "TU", "WE", "TH", "FR"].map((day) => ({ day }));
  const rows = [
    [
      "서비스 상태 점검",
      "2026-12-15T00:00:00Z",
      {
        frequency: "minutely",
        interval: 30,
        hours: [9, 10, 11, 12, 13, 14, 15, 16, 17],
        weekdays: days,
        until: "2026-12-31T08:30:00Z",
      },
    ],
    [
      "CLI 업데이트 점검",
      "2026-12-16T00:00:00Z",
      { frequency: "daily", interval: 3, times: ["09:00"] },
    ],
    [
      "프로젝트 현황 공유",
      "2026-12-16T00:00:00Z",
      {
        frequency: "weekly",
        interval: 2,
        weekStart: "MO",
        weekdays: [days[0], days[2]],
        times: ["09:00", "17:00"],
      },
    ],
    [
      "분기별 정산 자료 확인",
      "2026-12-31T08:00:00Z",
      {
        frequency: "monthly",
        interval: 1,
        months: [3, 6, 9, 12],
        weekdays: days,
        setPositions: [-1],
        times: ["17:00"],
      },
    ],
  ];
  return rows.map(([name, nextRunAt, recurrence], i) => ({
    name,
    scheduleId: "s-" + i,
    nextRunAt,
    recurrence,
    timeZone: zone,
    startLocal: [
      "2026-12-15T09:00",
      "2026-12-16T09:00",
      "2026-12-14T09:00",
      "2026-03-31T17:00",
    ][i],
    prompt:
      "변경 사항을 점검하고 별도 조치가 필요할 때 알려 줘.\n관련 작업과 원문 링크도 함께 남겨 줘.",
  }));
}

async function publishSchedules(page, schedules) {
  if (schedules.length) await mockScheduleDetails(page, schedules);
  await page.waitForFunction(
    () => window.__botScheduleListSource?.readyState === 1,
  );
  await page.evaluate(
    (data) =>
      window.__botScheduleListSource.emit("workspace-schedule-list-snapshot", data),
    {
      workspaceId,
      schedules: schedules.map((row) => ({ ...summary(row), botId, botName: task.title })),
    },
  );
}

function scheduledMessage(schedule) {
  const planned = Date.parse(schedule.nextRunAt);
  const meta = {
    type: "schedule-prompt",
    scheduleId: schedule.scheduleId,
    name: schedule.name,
    scheduledAt: schedule.nextRunAt,
    attemptedAt: new Date(planned + 180000).toISOString().replace(".000Z", "Z"),
    timeZone: schedule.timeZone,
  };
  const header = [
    "```caffold",
    ...Object.entries(meta).map(([key, value]) => key + ' = "' + value + '"'),
    "```",
  ].join("\n");
  // The conversation may display a queued message later than submission.
  const message = event("scheduled", "user_message", planned + 600000 - now, {
    turnId: "scheduled",
    text: schedule.prompt,
    sentByAgent: { ...meta, header },
  });
  return { header, meta, message };
}

test.describe("Bot schedules", () => {
  test.use({ timezoneId: "Asia/Seoul" });

  test("a schedule retries a failed move and only reads the requested version", {
    tag: ["@server-changes", "@webkit"]
  }, async ({ page }) => {
    const [row] = schedules();
    const current = { ...row, previousScheduleId: "older", prompt: "현재 원문" };
    const older = {
      ...row,
      scheduleId: "older",
      nextRunAt: null,
      nextScheduleId: row.scheduleId,
      prompt: "처음 원문",
    };

    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, detail);
    await setPageDisplayLocale(page, "ko");
    await publishSchedules(page, [current]);
    await mockScheduleDetails(page, [older]);

    const ids = [];
    const initial = Promise.withResolvers();
    const move = Promise.withResolvers();
    await page.route("**/api/bots/*/schedules/*", async (route) => {
      ids.push(route.request().url().split("/").at(-1));
      if (ids.length === 1) await initial.promise;
      else if (ids.length === 3) {
        await move.promise;
        return route.fulfill({ status: 500, json: { error: { message: "failed" } } });
      }
      return route.fallback();
    });

    const owner = page.locator("caffold-bot-automation");
    const trigger = owner.locator(".tool");
    const body = owner.locator("caffold-content-dialog .body");

    await trigger.click();
    await expect(owner.locator(".schedule")).toBeVisible();
    expect(ids).toEqual([]);

    await owner.locator(".schedule").click();
    await expect(body).toHaveAttribute("aria-busy", "true");
    await expect.poll(() => ids.length).toBe(1);

    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();

    await trigger.click();
    await owner.locator(".schedule").click();
    await expect(body).toContainText("현재 원문");
    initial.resolve();
    await expect(body.getByRole("button", { name: "다음 버전" })).toHaveCount(0);

    await waitForDialogMotion(owner.locator("caffold-content-dialog > dialog"));
    await page.keyboard.press("f");
    const hint = actionHintDialog(page).getByRole("button", { name: / — 이전 버전$/ });
    await expect(hint).toBeVisible();
    await page.keyboard.type(
      (await hint.getAttribute("data-action-hint-code")).toLowerCase(),
    );

    await expect(body.locator(".versions .spinner")).toBeVisible();
    await expect(body).toContainText("현재 원문");

    move.resolve();
    await expect(body.getByRole("alert")).toBeVisible();
    await expect(body).toContainText("현재 원문");

    await body.getByRole("button", { name: "다시 시도" }).press("Enter");
    await expect(body).toContainText("처음 원문");
    await expect(body).toBeFocused();
    await expect(body.getByRole("button", { name: "이전 버전" })).toHaveCount(0);

    await body.getByRole("button", { name: "다음 버전" }).click();
    await expect(body).toContainText("현재 원문");
    expect(ids).toEqual([row.scheduleId, row.scheduleId, "older", "older", row.scheduleId]);

    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  });

  test(
    "versions preserve a run and return focus to its link",
    { tag: ["@all-viewports", "@webkit"] },
    async ({ page }, info) => {
      const [first] = schedules();
      const { nextRunAt, ...base } = first;
      const a = {
        ...base,
        scheduleId: "A",
        prompt: "A 원문" + "\n\n첫 요청".repeat(40),
        nextScheduleId: "B",
      };
      const b = {
        ...base,
        scheduleId: "B",
        prompt: "B 원문",
        previousScheduleId: "A",
        nextScheduleId: "C",
      };
      const c = { ...first, scheduleId: "C", prompt: "C 원문", previousScheduleId: "B" };

      const runs = ["accepted", "rejected"].map((result, i) => ({
        runId: "run-" + i,
        schedule: b,
        scheduledAt: i ? "2026-12-14T00:00:00Z" : nextRunAt,
        attemptedAt: i ? "2026-12-14T00:00:00Z" : nextRunAt,
        result,
        reason: i ? "Offline" : null,
      }));

      await page.clock.setFixedTime(HISTORY_NOW);
      await mockRunHistory(page, botId, runs);

      await page.goto(`/bots/${botId}`);
      await emitTaskDetailBootstrap(page, detail);
      await setPageDisplayLocale(page, "ko");
      await publishSchedules(page, [c]);
      await mockScheduleDetails(page, [a, b, c]);

      const ids = [];
      const hold = Promise.withResolvers();
      await page.route("**/api/bots/*/schedules/*", async (route) => {
        ids.push(route.request().url().split("/").at(-1));
        if (ids.length === 1) {
          await hold.promise;
          return route.fulfill({ status: 500, json: { error: { message: "failed" } } });
        }
        return route.fallback();
      });

      const owner = page.locator("caffold-bot-automation");
      await owner.locator(".tool").click();
      await owner.locator(".history").click();

      const log = owner.locator(".body").first();
      const rows = historyRows(log);
      await expect(rows).toHaveCount(2);
      expect(ids).toEqual([]);

      const firstRow = rows.first();
      const initial = await runRowPosition(firstRow);
      await firstRow.click();
      await expect(firstRow.locator(".spinner")).toBeVisible();
      await expect(firstRow).toHaveAttribute("aria-expanded", "false");
      expect(await runRowPosition(firstRow)).toEqual(initial);
      await expectSpinnerSize(firstRow);

      hold.resolve();
      await log.getByRole("button", { name: "다시 시도" }).click();
      await expect(log.locator(".details")).toContainText("수락");
      await expect(rows.first()).toBeFocused();

      await rows.last().click();
      await expect(log.locator(".details").last()).toContainText("거절");
      await expect(log.locator(".details")).toHaveText([/교체됨/, /교체됨/]);

      const link = log
        .locator(".details")
        .last()
        .getByRole("button", { name: "이전 버전" });
      await link.scrollIntoViewIfNeeded();
      await link.focus();
      const top = await log.evaluate((el) => el.scrollTop);
      await link.press("Enter");

      const modal = owner
        .locator("caffold-content-dialog")
        .filter({ has: page.getByRole("dialog", { name: "일정", exact: true }) });
      await expect(modal).toContainText("A 원문");
      await expect(modal).not.toContainText("Offline");

      const body = modal.locator(".body");
      await waitForDialogMotion(modal.getByRole("dialog", { name: "일정", exact: true }));

      await page.keyboard.press("s");
      await page.keyboard.press("j");
      await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      expect(await log.evaluate((el) => el.scrollTop)).toBe(top);
      await page.keyboard.press("Escape");

      await modal.getByRole("button", { name: "다음 버전" }).click();
      await expect(modal).toContainText("B 원문");
      await expect(body).toBeFocused();
      expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
      await expect(modal).toContainText("교체됨");
      await captureReviewScreenshot(page, info, "schedule-versions");

      await modal.getByRole("button", { name: "다음 버전" }).click();
      await expect(modal).toContainText("C 원문");
      await expect(modal).toContainText("활성");
      await expect(modal.getByRole("button", { name: "다음 버전" })).toHaveCount(0);

      await page.keyboard.press("Escape");
      await expect(link).toBeFocused();
      expect(await log.evaluate((el) => el.scrollTop)).toBe(top);
      await expect(log.locator(".details")).toHaveCount(2);
      await expect(log.locator(".details").last()).toContainText("Offline");
      expect(ids).toEqual(["B", "B", "B", "A", "B", "C"]);

      await log
        .locator(".details")
        .last()
        .getByRole("button", { name: "다음 버전" })
        .click();
      await expect(modal).toContainText("C 원문");
      await modal.getByRole("button", { name: "닫기" }).click();
      await expect(log.locator(".details")).toHaveCount(2);
    },
  );

  test(
    "Automation keeps the draft, follows the selected schedule and returns to Orbit",
    { tag: ["@all-viewports", "@webkit"] },
    async ({ page }, info) => {
      await page.clock.setFixedTime(new Date("2026-12-14T23:00:00Z"));
      await page.goto(`/bots/${botId}`);
      await emitTaskDetailBootstrap(page, detail);
      await setPageDisplayLocale(page, "ko");
      const draft = page.locator(
        'caffold-bot-detail textarea[name="prompt"]:visible',
      );
      await draft.fill("오늘 회의 준비 상황을 확인해 줘.");

      const header = page.locator("caffold-bot-automation");
      const trigger = header.getByRole("button", { name: "자동화" });
      const panel = header.locator("#automation");
      await trigger.click();
      await expect(panel).toContainText("불러오는 중");
      await expect(panel).not.toBeFocused();
      await publishSchedules(page, []);
      await expect(
        panel.getByRole("button", { name: "실행 기록" }),
      ).toBeVisible();
      await captureReviewScreenshot(page, info, "automation-empty");

      const current = schedules();
      await publishSchedules(page, current);
      const rows = panel.locator(".schedule");
      await expect(rows).toHaveCount(4);
      await expect(rows.first()).toContainText("09:00–17:30");
      await expect(rows.first()).toContainText("오늘 09:00");
      await expect(rows.last()).toContainText("각 달의 마지막 평일");
      await expect(panel).not.toContainText("Asia/Seoul");
      await expect(panel).toBeInViewport({ ratio: 0.99 });
      await captureReviewScreenshot(page, info, "automation");

      await rows.nth(1).press("Enter");
      const dialog = header.locator("caffold-content-dialog .body");
      await expect(panel).toBeHidden();
      await expect(dialog).toContainText("Asia/Seoul");
      const preview = dialog.locator("caffold-markdown-preview");
      await expect(preview).toHaveAttribute("data-render-state", "markdown");
      await expect(preview).toContainText(current[1].prompt);
      await expect(dialog.getByRole("button", { name: "프롬프트 복사" })).toBeVisible();
      const paragraph = await preview.locator("p").elementHandle();
      await captureReviewScreenshot(page, info, "schedule-detail");

      await paragraph.evaluate((p) => window.getSelection().selectAllChildren(p));
      current[1].nextRunAt = "2026-12-19T00:00:00Z";
      await publishSchedules(page, current);
      await expect(dialog.locator("dd").last()).toContainText("19");
      expect(await paragraph.evaluate((p) => p.isConnected)).toBe(true);
      expect(await page.evaluate(() => window.getSelection().toString())).toContain("별도 조치");

      await mockScheduleDetails(page, [{ ...current[1], nextRunAt: null }]);
      await publishSchedules(page, []);
      await expect(dialog).toContainText("종료됨");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();

      await trigger.press("Enter");
      const foreign = schedules("America/New_York");
      foreign[0].recurrence = null;
      await publishSchedules(page, foreign);
      await expect(rows.first()).toContainText("한 번");
      await expect(rows.first()).toContainText("America/New_York");
      await rows.first().click();
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
      await expect(draft).toHaveValue("오늘 회의 준비 상황을 확인해 줘.");
    },
  );

  test(
    "a schedule renders Markdown in the dialog scrollport and leaves wide code scrollable",
    { tag: ["@all-viewports", "@webkit"] },
    async ({ page }, info) => {
      const [schedule] = schedules();
      schedule.prompt = [
        "## 확인할 항목",
        "",
        "1. [담당 작업](/tasks/usage)에 **변경 사항**을 물어봐.",
        "2. [기획서](/notes/plan)에 기록해 줘.",
        "",
        "```text",
        "example ".repeat(32),
        "```",
        "",
        ...Array.from({ length: 26 }, (_, i) => `- 확인 사항 ${i + 1}`),
      ].join("\n");

      await page.goto(`/bots/${botId}`);
      await emitTaskDetailBootstrap(page, detail);
      await setPageDisplayLocale(page, "ko");
      await publishSchedules(page, [schedule]);
      const owner = page.locator("caffold-bot-automation");
      await owner.locator(".tool").click();
      await owner.locator(".schedule").click();
      await waitForDialogMotion(owner.locator("dialog[open]"));
      const body = owner.locator(".body");
      const preview = body.locator("caffold-markdown-preview");
      await expect(preview.locator("h2")).toHaveText("확인할 항목");
      const title = await body.locator(".prompt-heading h3").boundingBox();
      const heading = await preview.locator("h2").boundingBox();
      expect(heading.x).toBeCloseTo(title.x, 0);
      await expect(preview.locator("ol strong")).toHaveText("변경 사항");
      await expect(preview.getByRole("link", { name: "담당 작업" })).toHaveAttribute("href", "/tasks/usage");
      await expect(preview.getByRole("link", { name: "기획서" })).toHaveAttribute("href", "/notes/plan");

      expect(await body.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await preview.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
      expect(await preview.locator("pre").evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
      await captureReviewScreenshot(page, info, "schedule-markdown");
      await preview.locator("ul li").last().scrollIntoViewIfNeeded();
      expect(await body.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      expect(await preview.evaluate(el => el.scrollTop)).toBe(0);
    },
  );

  test("a schedule links to the same Bot's Files through Action Hints without covering the destination", {
    tag: ["@server-changes", "@webkit"]
  }, async ({ page }) => {
    const [schedule] = schedules();
    const files = `/workspaces/${workspaceId}/files?bot=${botId}`;
    schedule.prompt = `Read [Tickets](${files}).`;
    await page.route(`**/api/workspaces/${workspaceId}/files-root`, route =>
      route.fulfill({ json: { path: "src/planner/missing-schedule-files" } }));

    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, detail);
    await publishSchedules(page, [schedule]);
    const owner = page.locator("caffold-bot-automation");
    await owner.locator(".tool").click();
    await owner.locator(".schedule").click();
    const dialog = owner.locator("caffold-content-dialog > dialog");
    await waitForDialogMotion(dialog);
    await expect(owner.getByRole("link", { name: "Tickets" })).toBeVisible();

    const origin = await page.evaluate(() => performance.timeOrigin);
    await page.keyboard.press("f");
    const hints = actionHintDialog(page);
    await expect(hints.getByRole("button", { name: / — Copy Prompt$/ })).toBeVisible();
    const target = hints.getByRole("button", { name: / — Open Tickets$/ });
    await expect(target).toBeVisible();
    const code = await target.getAttribute("data-action-hint-code");
    await page.keyboard.type(code.toLowerCase());
    await expect(page).toHaveURL(files);
    await expect(dialog).toBeHidden();
    await expect(page.locator("caffold-bot-files")).toBeVisible();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
  });

  test("Copy keeps the complete schedule source including the opening YAML lines", {
    tag: "@server-changes"
  }, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const [schedule] = schedules();
    schedule.prompt = "---\nowner: CLI\n---\n\nCheck **updates** in [this Task](/tasks/usage).\n";
    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, detail);
    await publishSchedules(page, [schedule]);
    const owner = page.locator("caffold-bot-automation");
    await owner.locator(".tool").click();
    await owner.locator(".schedule").click();
    await expect(owner.locator(".prompt strong")).toHaveText("updates");
    await expect(owner.locator(".prompt")).toContainText("owner: CLI");
    await owner.locator(".prompt").getByRole("button").click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(schedule.prompt);
  });

  test(
    "Run history pages only while open, preserves expanded rows and refreshes on reopening",
    { tag: ["@all-viewports", "@webkit"] },
    async ({ page }, info) => {
      const rows = schedules();
      const runs = Array.from({ length: 21 }, (_, i) => {
        const slot = i % 4;
        const hour = 14 - slot * 2;
        const time = String(hour).padStart(2, "0") + ":00";
        // The last one stands alone, weeks before the others.
        const at = Date.UTC(2026, i < 20 ? 11 : 10, 15 - Math.floor(i / 4), hour - 9);
        return {
          runId: "run-" + i,
          schedule: {
            scheduleId: "former-" + slot,
            name: slot === 3 ? "아침 브리핑" : rows[slot].name,
            prompt: "오늘 변경된 사항과 확인할 내용을 정리해 줘.",
            timeZone: "Asia/Seoul",
            startLocal: "2026-12-01T" + time,
            recurrence: { frequency: "daily", interval: 1, times: [time] },
          },
          scheduledAt: new Date(at).toISOString(),
          attemptedAt: new Date(at + 180000).toISOString(),
          result: i === 2 ? "unconfirmed" : i === 3 ? "rejected" : "accepted",
          reason: i === 2
            ? "Codex app-server turn/start request 15 timed out after 30000ms."
            : i === 3
              ? "The bot's managed directory is unavailable."
              : null,
        };
      });

      await mockScheduleDetails(page, runs.map((run) => run.schedule));
      const latest = {
        ...runs[0],
        runId: "next",
        scheduledAt: "2026-12-16T05:00:00Z",
        attemptedAt: "2026-12-16T05:01:00.000Z",
      };
      await page.clock.setFixedTime(HISTORY_NOW);
      const log = await mockRunHistory(page, botId, runs);
      let refused = 0;
      await page.route("**/api/bots/*/schedule-runs?*", (route) => {
        if (log.requests.length !== 1 || refused++) return route.fallback();
        return route.fulfill({ status: 500, json: { error: { message: "failed" } } });
      });
      const lastDays = () => log.requests.map((edges) => koreanDay(edges.at(-1) - 1));

      await page.goto(`/bots/${botId}`);
      await emitTaskDetailBootstrap(page, detail);
      await setPageDisplayLocale(page, "ko");
      await publishSchedules(page, []);
      const header = page.locator("caffold-bot-automation");
      const trigger = header.locator('[popovertarget="automation"]');
      const history = header.locator(".history");

      await trigger.click();
      expect(log.requests).toEqual([]);
      await history.click();
      const dialog = header.locator("caffold-content-dialog .body");
      const run = historyRows(dialog);
      await expect(run).toHaveCount(20);
      await expect(run.first()).not.toContainText("수락");
      await expect(run.nth(2)).toContainText("미확인");
      await expect(run.nth(3)).toContainText("거절");
      await captureReviewScreenshot(page, info, "history");

      await run.first().click();
      await expect(dialog.locator(".details")).toContainText("수락");
      await expect(dialog.locator(".details")).toContainText("Asia/Seoul");
      await expect(dialog.locator(".details")).toContainText(runs[0].schedule.prompt);
      await expect(dialog.locator(".reason")).toHaveCount(0);
      await captureReviewScreenshot(page, info, "history-expanded");

      await run.nth(3).click();
      await expect(dialog.locator(".details")).toHaveCount(2);
      await expect(dialog.locator(".details").last()).toContainText("거절");
      await run.first().click();
      await run.nth(2).click();
      await expect(dialog.locator(".details").first()).toContainText("미확인");
      await expect(dialog.locator(".reason")).toHaveText([runs[2].reason, runs[3].reason]);
      await run.nth(2).scrollIntoViewIfNeeded();
      await captureReviewScreenshot(page, info, "history-exceptions");

      await run.first().click();
      await publishSchedules(page, rows);
      await expect(run).toHaveCount(20);
      await run.last().scrollIntoViewIfNeeded();
      await expect(dialog.getByRole("alert")).toBeVisible();
      await dialog.getByRole("button", { name: "다시 시도" }).click();
      await expect(run).toHaveCount(21);
      await expect(run.first()).toHaveAttribute("aria-expanded", "true");
      // The days between without a run are not asked for.
      expect(lastDays()).toEqual(["2026-12-16", "2026-11-10"]);
      expect(refused).toBe(2);

      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
      log.runs = [latest, ...runs];
      await trigger.click();
      await history.click();
      await expect(run.first().locator("time")).toHaveAttribute("datetime", latest.attemptedAt);
      await expect(dialog.locator(".details")).toHaveCount(0);
      expect(lastDays()).toEqual(["2026-12-16", "2026-11-10", "2026-12-16"]);
    },
  );

  test("Run history gathers what a schedule did in one day into a row", {
    tag: "@server-steady"
  }, async ({ page }, info) => {
    const [{ nextRunAt, ...schedule }, { nextRunAt: other, ...daily }] = schedules();
    const run = (schedule, at, result = "accepted") => ({
      runId: `${schedule.scheduleId}-${at}`,
      schedule,
      scheduledAt: at,
      attemptedAt: at,
      result,
      reason: result === "accepted" ? null : "The bot's managed directory is unavailable.",
    });
    await mockScheduleDetails(page, [schedule, daily]);
    await page.clock.setFixedTime(HISTORY_NOW);
    await mockRunHistory(page, botId, [
      ...Array.from({ length: 18 }, (_, i) =>
        run(schedule, new Date(Date.UTC(2026, 11, 16, 0, 30 * i)).toISOString(), i === 4 ? "rejected" : "accepted")),
      run(daily, "2026-12-16T00:00:00Z"),
      run(schedule, "2026-12-15T00:00:00Z"),
    ]);

    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, detail);
    await setPageDisplayLocale(page, "ko");
    await publishSchedules(page, []);
    const owner = page.locator("caffold-bot-automation");
    await owner.locator(".tool").click();
    await owner.locator(".history").click();
    const rows = historyRows(owner);
    await expect(owner.locator(".day")).toHaveText([/12월 16일/, /12월 15일/]);
    await expect(rows).toHaveText([
      /09:00–\s*17:30\s*서비스 상태 점검 ×18\s*거절 1/,
      /09:00\s*CLI 업데이트 점검/,
      /09:00\s*서비스 상태 점검/,
    ]);
    await expect(rows.last().locator(".count")).toHaveCount(0);
    const ends = await rows.locator(".indicator").evaluateAll((all) =>
      all.map((element) => Math.round(element.getBoundingClientRect().right)));
    expect(new Set(ends).size).toBe(1);
    // Beside two lines of time, the rest stays on the first.
    const middles = await rows.first().evaluate((row) =>
      ["time", ".name", "caffold-run-outcome", ".indicator"].map((part) => {
        const { top, bottom } = row.querySelector(part).getBoundingClientRect();
        return (top + bottom) / 2;
      }));
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(1.5);

    await rows.first().click();
    const list = owner.locator("caffold-schedule-details li");
    await expect(list).toHaveCount(10);
    await expect(list.first()).toContainText(/11:00\s*거절/);
    await waitForDialogMotion(owner.locator("dialog[open]"));
    await captureReviewScreenshot(page, info, "history-runs");
    await owner.getByRole("button", { name: "더 보기" }).click();
    await expect(list).toHaveCount(18);
  });

  test("each expanded run shows and copies its own saved Markdown", {
    tag: "@server-changes"
  }, async ({ page, context }, info) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const runs = schedules().slice(0, 2).reverse().map(({ nextRunAt, ...schedule }, i) => ({
      runId: "r-" + i,
      schedule: {
        ...schedule,
        prompt: i ? "Run `status` first." : "**Earlier prompt**\n\n- Ask [PM](/bots/pm).",
      },
      scheduledAt: nextRunAt,
      attemptedAt: nextRunAt,
      result: "accepted",
      reason: null,
    }));

    const earlier = {
      ...runs[1].schedule,
      scheduleId: "old",
      prompt: "First version",
      nextScheduleId: runs[1].schedule.scheduleId,
    };
    runs[1].schedule.previousScheduleId = earlier.scheduleId;
    await mockScheduleDetails(page, [...runs.map((run) => run.schedule), earlier]);
    await page.clock.setFixedTime(HISTORY_NOW);
    await mockRunHistory(page, botId, runs);

    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, detail);
    await publishSchedules(page, []);
    const owner = page.locator("caffold-bot-automation");
    await owner.locator(".tool").click();
    await owner.locator(".history").click();
    const rows = historyRows(owner);
    await rows.last().click();
    await rows.first().click();
    const prompts = owner.locator(".prompt");
    await expect(prompts.first().locator("strong")).toHaveText("Earlier prompt");
    await expect(prompts.first().getByRole("link")).toHaveAttribute("href", "/bots/pm");
    await expect(prompts.last().locator("code")).toHaveText("status");
    await captureReviewScreenshot(page, info, "history-markdown");
    for (const [i, run] of runs.entries()) {
      await prompts.nth(i).getByRole("button", { name: "Copy Prompt" }).click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(run.schedule.prompt);
    }
    await rows.first().click();
    await expect(prompts).toHaveCount(1);
    await expect(prompts.locator("code")).toHaveText("status");

    await owner.getByRole("button", { name: "Previous version" }).click();
    const modal = owner.locator("caffold-content-dialog").last();
    await expect(modal).toContainText(earlier.prompt);
    await waitForDialogMotion(modal.getByRole("dialog", { name: "Schedule", exact: true }));

    await page.keyboard.press("f");
    const hints = actionHintDialog(page);
    const copy = hints.getByRole("button", { name: / — Copy Prompt$/ });
    await expect(copy).toHaveCount(1);
    await expect(hints.getByRole("button", { name: / — Next version$/ })).toBeVisible();
    await expect(hints.getByRole("button", { name: / — Previous version$/ })).toHaveCount(0);

    await page.keyboard.type(
      (await copy.getAttribute("data-action-hint-code")).toLowerCase(),
    );
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(earlier.prompt);
  });

  test(
    "Run history highlights the keyboard row without moving its content",
    { tag: ["@all-viewports", "@webkit"] },
    async ({ page, browserName }, info) => {
      const runs = schedules().slice(0, 2).reverse().map(({ nextRunAt, ...schedule }, i) => ({
        runId: schedule.scheduleId,
        schedule,
        scheduledAt: nextRunAt,
        attemptedAt: nextRunAt,
        result: i ? "unconfirmed" : "rejected",
        reason: i ? null : "The bot's managed directory is unavailable.",
      }));
      await mockScheduleDetails(page, runs.map((run) => run.schedule));
      await page.clock.setFixedTime(HISTORY_NOW);
      await mockRunHistory(page, botId, runs);

      await page.goto(`/bots/${botId}`);
      await emitTaskDetailBootstrap(page, detail);
      await setPageDisplayLocale(page, "ko");
      await publishSchedules(page, []);
      const header = page.locator("caffold-bot-automation");
      await header.locator(".tool").click();
      await header.locator(".history").click();
      const rows = historyRows(header);
      await expect(rows).toHaveCount(2);
      await waitForDialogMotion(header.locator("dialog[open]"));
      await page.mouse.move(0, 0);

      const first = rows.first();
      const highlight = () => first.evaluate((row) => getComputedStyle(row, "::before").backgroundColor);
      const positions = () => first.evaluate((row) => {
        const left = row.parentElement.getBoundingClientRect().left;
        return [row, ...row.children].map((el) => {
          const rect = el.getBoundingClientRect();
          return [Math.round(rect.left - left), Math.round(rect.width)];
        });
      });

      const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
      await rows.last().press(`Shift+${tab}`);
      await expect(first).toBeFocused();
      await first.press("Enter");
      await expect(first).toHaveAttribute("aria-expanded", "true");
      await expect(first).toBeFocused();
      await expect(header.locator("caffold-markdown-preview")).toHaveAttribute("data-render-state", "markdown");
      const focused = await positions();
      const paint = await first.evaluate((row) => {
        const style = getComputedStyle(row, "::before");
        return {
          left: Number.parseFloat(style.left),
          right: Number.parseFloat(style.right),
          color: style.backgroundColor,
          inset: row.getBoundingClientRect().left
            - row.getRootNode().host.closest(".body").getBoundingClientRect().left,
        };
      });
      expect(paint.left).toBeLessThan(0);
      expect(paint.right).toBe(paint.left);
      expect(paint.inset + paint.left).toBeGreaterThanOrEqual(0);
      expect(paint.color).not.toBe("rgba(0, 0, 0, 0)");
      await captureReviewScreenshot(page, info, "history-keyboard");

      await first.press("Space");
      await expect(first).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press(tab);
      await expect(rows.last()).toBeFocused();
      expect(await highlight()).toBe("rgba(0, 0, 0, 0)");
      await rows.last().press("Space");
      await expect(header.locator(".details")).toContainText("미확인");
      await expect(header.locator(".reason")).toHaveCount(0);
      await rows.last().press("Space");

      await first.click();
      await expect(first).toHaveAttribute("aria-expanded", "true");
      await expect(header.locator("caffold-markdown-preview")).toHaveAttribute("data-render-state", "markdown");
      await page.mouse.move(0, 0);
      expect(await highlight()).toBe("rgba(0, 0, 0, 0)");
      expect(await positions()).toEqual(focused);
      await captureReviewScreenshot(page, info, "history-pointer");

      // The browser's transient tap highlight must not become a persistent row selection.
      if (info.project.use.hasTouch) {
        await first.tap();
        await expect(first).toHaveAttribute("aria-expanded", "false");
        await first.tap();
        await expect(first).toHaveAttribute("aria-expanded", "true");
        expect(await highlight()).toBe("rgba(0, 0, 0, 0)");
        expect(await positions()).toEqual(focused);
      }
    },
  );

  test(
    "Run history keeps multiline errors as selectable plain text in a narrow RTL dialog",
    { tag: "@phone" },
    async ({ page }, info) => {
      await page.setViewportSize({ width: 320, height: 700 });
      await page.addInitScript(() =>
        localStorage.setItem("caffold:settings", JSON.stringify({ themeMode: "dark" })),
      );
      const { nextRunAt, ...schedule } = schedules()[0];
      const reason = "Agent response missing <turn>.\nRequest " + "0123456789abcdef".repeat(5);
      const run = {
        runId: "missing-turn",
        schedule,
        scheduledAt: nextRunAt,
        attemptedAt: nextRunAt,
        result: "unconfirmed",
        reason,
      };
      await mockScheduleDetails(page, [schedule]);
      await page.clock.setFixedTime(HISTORY_NOW);
      await mockRunHistory(page, botId, [run]);

      await page.goto(`/bots/${botId}`);
      await emitTaskDetailBootstrap(page, detail);
      await setPageDisplayLocale(page, "ar");
      await publishSchedules(page, []);
      const header = page.locator("caffold-bot-automation");
      await header.locator(".tool").tap();
      await header.locator(".history").tap();
      await historyRows(header).press("Enter");
      const error = header.locator(".reason");
      await expect(error).toBeVisible();
      expect(await error.textContent()).toBe(reason);
      await expect(error).toHaveCSS("white-space", "pre-wrap");
      await expect(error).toHaveCSS("user-select", "text");
      await expect(error).toHaveCSS("direction", "ltr");
      await expect(header.locator("caffold-markdown-preview")).toHaveAttribute("data-render-state", "markdown");
      await expect(header.locator(".body")).toHaveCSS("direction", "rtl");
      expect(await header.locator(".body").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await captureReviewScreenshot(page, info, "history-rtl");
    },
  );

  test(
    "scheduled prompts show the name and keep the original request in message details",
    { tag: ["@all-viewports", "@webkit"] },
    async ({ page }, info) => {
      const [schedule] = schedules();
      const { meta, header, message } = scheduledMessage(schedule);
      await page.goto(`/bots/${botId}`);
      await emitTaskDetailBootstrap(page, { ...detail, events: [message] });
      await setPageDisplayLocale(page, "ko");
      const item = page
        .locator("caffold-user-message")
        .filter({ hasText: "Caffold 예약 요청" });
      await expect(item).toContainText(schedule.name);
      await expect(item).not.toContainText(schedule.prompt);
      await captureReviewScreenshot(page, info, "scheduled-summary");

      await item.getByRole("button", { name: "Caffold 예약 요청" }).click();
      const dialog = page.locator("caffold-agent-message-dialog");
      await expect(dialog.locator("pre")).toContainText(
        header + "\n\n" + schedule.prompt,
      );
      const attempted = dialog.locator(
        '[data-agent-message-field="attempted-at"] time',
      );
      await expect(
        dialog.locator('[data-agent-message-field="scheduled-at"] time'),
      ).toHaveAttribute("datetime", meta.scheduledAt);
      await expect(
        dialog.locator('[data-agent-message-field="received"] time'),
      ).toContainText(/0?9:10/);
      await expect(attempted).toHaveAttribute("datetime", meta.attemptedAt);
      await expect(attempted).toContainText(/0?9:03/);
      await captureReviewScreenshot(page, info, "scheduled-prompt");
    },
  );

  test("Automation reads earlier history until the list fills, and opens accepted runs in place", {
    tag: ["@server-changes", "@webkit"]
  }, async ({ page }) => {
    const [first] = schedules();
    const { nextRunAt, ...schedule } = first;
    await mockScheduleDetails(page, [schedule]);
    await page.clock.setFixedTime(HISTORY_NOW);
    const log = await mockRunHistory(page, botId, [nextRunAt, "2026-09-01T00:00:00Z"].map((at) => ({
      runId: at,
      schedule,
      scheduledAt: at,
      attemptedAt: at,
      result: "accepted",
      reason: null,
    })));

    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, detail);
    await publishSchedules(page, []);
    const header = page.locator("caffold-bot-automation");
    await header.locator('[popovertarget="automation"]').click();
    await header.getByRole("button", { name: "Run history" }).click();
    const dialog = header.locator("caffold-content-dialog .body");
    const rows = historyRows(dialog);
    await expect(rows).toHaveCount(2);
    expect(log.requests.map((edges) => koreanDay(edges.at(-1) - 1))).toEqual(["2026-12-16", "2026-09-01"]);
    await expect(rows.locator("caffold-run-outcome")).toHaveCount(0);

    await rows.first().press("Space");
    await expect(dialog.locator(".details .outcome")).toContainText("Accepted");
    await rows.first().press("Space");
    await expect(dialog.locator(".details")).toHaveCount(0);
    await expect(rows.first()).toBeFocused();
  });

  test("Automation retains original names and prompts across every display language", {
    tag: "@phone"
  }, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(`/bots/${botId}`);
    const current = schedules();
    const schedule = current[1];
    const { header, message } = scheduledMessage(schedule);
    await emitTaskDetailBootstrap(page, { ...detail, events: [message] });
    await publishSchedules(page, current);
    const automation = page.locator("caffold-bot-automation");
    const opener = automation.locator('[popovertarget="automation"]');
    const item = page
      .locator("caffold-user-message")
      .filter({ hasText: schedule.name });
    const panel = automation.locator("#automation");
    const locales = [
      "en",
      "ko",
      "es",
      "fr",
      "de",
      "pt",
      "it",
      "ru",
      "ar",
      "ja",
      "zh-Hans",
      "zh-Hant",
    ];

    await opener.click();
    for (const locale of locales) {
      await setPageDisplayLocale(page, locale);
      await expect(item).toContainText(schedule.name);
      await expect(panel.locator(".schedule").nth(1)).toContainText(
        schedule.name,
      );
      await expect(panel).not.toContainText(/undefined|\{duration\}/);
      expect(
        await panel.evaluate((el) => el.scrollWidth <= el.clientWidth),
        locale,
      ).toBe(true);
      await expect(
        panel
          .locator(".schedule")
          .last()
          .locator(".condition")
          .last()
          .locator("bdi"),
      ).toContainText(/17:00|١٧:٠٠/);
    }

    await panel.locator(".schedule").nth(1).click();
    const prompt = automation.locator(".prompt");
    const button = prompt.getByRole("button");
    for (const locale of locales) {
      await setPageDisplayLocale(page, locale);
      const label = await prompt.locator("h3").innerText();
      await expect(button).toHaveAccessibleName(new RegExp(label));
      await expect(button).toHaveAttribute("title", await button.getAttribute("aria-label"));
      if (locale === "ko") await expect(button).toHaveAccessibleName("프롬프트 복사");
      if (locale === "en") await expect(button).toHaveAccessibleName("Copy Prompt");
      await expect(prompt.locator("caffold-markdown-preview")).toHaveText(schedule.prompt);
      expect(await prompt.evaluate(el => el.scrollWidth <= el.clientWidth), locale).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
    await item.locator(".task-user-message-sent-by-agent").click();
    const dialog = page.locator("caffold-agent-message-dialog");
    for (const locale of locales) {
      await setPageDisplayLocale(page, locale);
      await expect(dialog.locator("pre")).toContainText(
        header + "\n\n" + schedule.prompt,
      );
      await expect(
        dialog.locator('[data-agent-message-field="schedule"]'),
      ).toContainText(schedule.name);
    }
  });
});

function summary({ prompt, active, previousScheduleId, nextScheduleId, ...schedule }) {
  return schedule;
}

async function mockScheduleDetails(page, rows) {
  await page.route("**/api/bots/*/schedules/*", (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    const row = rows.find((s) => s.scheduleId === id);
    if (!row) return route.fallback();

    return route.fulfill({
      json: {
        active: Boolean(row.nextRunAt),
        previousScheduleId: null,
        nextScheduleId: null,
        nextRunAt: null,
        ...row,
      },
    });
  });
}

function historyRows(owner) {
  return owner.locator("caffold-schedule-items .entry > .row");
}

function koreanDay(at) {
  return new Date(at + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function runRowPosition(row) {
  return row.evaluate((element) => {
    const name = element.querySelector(".name");
    return [element.offsetHeight, name.offsetLeft, name.offsetWidth];
  });
}

async function expectSpinnerSize(row) {
  const { rem, slot, ring } = await row.locator(".indicator").evaluate((el) => ({
    rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    slot: [el.offsetWidth, el.offsetHeight],
    ring: [el.firstElementChild.offsetWidth, el.firstElementChild.offsetHeight],
  }));

  expect(slot).toEqual([Math.round(rem), Math.round(rem)]);
  expect(ring).toEqual([Math.round(rem * 0.875), Math.round(rem * 0.875)]);
}

test(
  "Automation channel retry and long translated conditions stay in the popover",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        "caffold:settings",
        JSON.stringify({ interfaceScalePercent: 120, themeMode: "dark" }),
      ),
    );
    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, detail);
    await page.waitForFunction(
      () => window.__botScheduleListSource?.readyState === 1,
    );
    await page.evaluate(() =>
      window.__botScheduleListSource.emitChannelError(),
    );

    const header = page.locator("caffold-bot-automation");
    const opener = header.locator('[popovertarget="automation"]');
    await opener.click();
    const panel = header.locator("#automation");
    await expect(panel.getByRole("alert")).toBeVisible();
    await expect(panel.locator(".retry svg")).toBeVisible();

    await panel.locator(".retry").press("Enter");
    await expect(opener).toBeFocused();
    await publishSchedules(page, schedules());
    await expect(panel.locator(".schedule")).toHaveCount(4);
    await setPageDisplayLocale(page, "ko");
    await captureReviewScreenshot(page, info, "automation-dark");

    if (info.project.name === "phone")
      await page.setViewportSize({ width: 320, height: 680 });
    const rows = schedules();
    rows[0].name =
      "مراجعة توافق واجهة سطر الأوامر مع الإصدارات السابقة والتحقق من نتائج الاختبارات على جميع أنظمة التشغيل";
    rows[1].recurrence.times = Array.from(
      { length: 24 },
      (_, i) => String(i).padStart(2, "0") + ":00",
    );
    await publishSchedules(page, rows);
    await setPageDisplayLocale(page, "ar");
    await expect(opener).toHaveAttribute("title", "الأتمتة");
    await expect(panel.locator(".schedule").first()).toContainText(
      rows[0].name,
    );
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await captureReviewScreenshot(page, info, "automation-rtl");
    await panel.locator(".schedule").last().scrollIntoViewIfNeeded();
    await expect(panel.locator(".schedule").last()).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
  },
);

test("the Automation heading stays put as schedules scroll under it, clear of Tab and hints", {
  tag: ["@server-steady", "@webkit"]
}, async ({ page, browserName }) => {
  const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await publishSchedules(page, [1, 2, 3].flatMap((n) =>
    schedules().map((row) => ({ ...row, scheduleId: `${row.scheduleId}-${n}`, name: `${row.name} ${n}` }))));
  const automation = page.locator("caffold-bot-automation");
  const opener = automation.locator('[popovertarget="automation"]');
  const panel = automation.locator("#automation");
  const band = panel.locator(".heading");
  const rows = panel.locator(".schedule");
  await opener.press("Enter");
  await expect(rows).toHaveCount(12);

  const rest = await pinnedBand(band);
  expect(rest.covers).toBe(true);
  await panel.evaluate((el) => (el.scrollTop = el.scrollHeight));
  expect(await pinnedBand(band)).toEqual(rest);

  // Tab back to a schedule the heading partly covers brings it out below.
  await panel.evaluate((el) => {
    const bottom = el.querySelector(".heading").getBoundingClientRect().bottom;
    const row = el.querySelectorAll(".schedule")[5].getBoundingClientRect();
    el.scrollTop += row.top - bottom + 10;
  });
  await rows.nth(6).focus();
  await page.keyboard.press(`Shift+${tab}`);
  await expect(rows.nth(5)).toBeFocused();
  const heading = await band.boundingBox();
  expect((await rows.nth(5).boundingBox()).y).toBeGreaterThan(heading.y + heading.height);

  // Run history, behind the heading, takes no hint.
  await panel.evaluate((el) => {
    const bottom = el.querySelector(".heading").getBoundingClientRect().bottom;
    const history = el.querySelector(".history").getBoundingClientRect();
    el.scrollTop += history.top + history.height / 2 - bottom + 5;
  });
  await page.keyboard.press("f");
  const hints = popoverActionHintDialog(page);
  await expect(hints.getByRole("button", { name: / — 서비스 상태 점검 1$/ })).toBeVisible();
  await expect(hints.getByRole("button", { name: / — Run history$/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(hints).toBeHidden();
  await expect(panel).toBeHidden();
  await expect(opener).toBeFocused();
});

test("Action Hints reach Automation even with no schedules", {
  tag: ["@server-changes", "@webkit"]
}, async ({ page }) => {
  await mockRunHistory(page, botId);
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  await publishSchedules(page, []);

  await activateActionHintIntoPopover(page, "Automation");
  const hints = popoverActionHintDialog(page)
    .locator("[data-action-hint-code]")
    .filter({ visible: true });
  await expect(hints).toHaveCount(2);
  const hint = popoverActionHintDialog(page).getByLabel("Run history");
  await page.keyboard.type(
    (await hint.getAttribute("data-action-hint-code")).toLowerCase(),
  );
  const automation = page.locator("caffold-bot-automation");
  await expect(automation.locator(".body")).toContainText("No runs yet");
  await page.keyboard.press("Escape");
  await expect(
    automation.locator('[popovertarget="automation"]'),
  ).toBeFocused();
});

test(
  "workspace selection and fixed membership follow the New Task directory field",
  { tag: "@all-viewports" },
  async ({ page }, info) => {
    const reference = { ...task, botId: undefined, cwd: "project", cwdPath: "project" };
    await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
      route.fulfill({ json: activeTaskProjection([reference]) }),
    );

    const look = (locator) => locator.evaluate((element) => {
      const style = getComputedStyle(element);
      const { x, width, height } = element.getBoundingClientRect();
      return {
        x, width, height,
        gap: style.columnGap,
        padding: style.padding,
        radius: style.borderRadius,
        border: style.border,
        font: style.fontSize,
        lineHeight: style.lineHeight,
        background: style.backgroundColor,
      };
    });
    const glyph = (locator) => locator.evaluate((svg) => ({
      shape: svg.innerHTML,
      color: getComputedStyle(svg).color,
    }));

    const menuShape = async (button, name) => {
      await waitForInitialRoute(page);
      await button.click();
      const items = page.locator(":popover-open > button");
      await expect(items).toHaveCount(3);
      const result = await items.evaluateAll((choices) => choices.map((choice) => {
        const style = getComputedStyle(choice);
        const icon = choice.querySelector("svg").getBoundingClientRect();
        return {
          padding: style.padding,
          gap: style.columnGap,
          height: style.height,
          font: style.fontSize,
          inset: choice.getBoundingClientRect().top - choice.parentElement.getBoundingClientRect().top,
          icon: [icon.width, icon.height],
        };
      }));
      await captureReviewScreenshot(page, info, name);
      await page.keyboard.press("Escape");
      await expect(items).toHaveCount(0);
      return result;
    };

    await page.goto("/tasks");
    const taskMenu = await menuShape(
      page.getByRole("button", { name: "Task list actions" }),
      "reference-list-actions",
    );

    await page.goto("/tasks/new");
    const field = page.locator("caffold-task-new .task-directory-field-box");
    await expect(field).toBeVisible();
    const folder = await glyph(field.locator(".task-directory-field-icon svg"));
    const taskBox = await look(field);
    const pencil = await look(field.locator(".task-directory-field-edit"));
    const spacing = await gap(field, page.locator("caffold-task-new .task-composer-panel"));
    await captureReviewScreenshot(page, info, "reference-directory");

    await page.goto("/?section=fixture-section-1");
    const fixed = page.locator("caffold-section-detail .task-create-fixed-directory");
    await expect(fixed).toBeVisible();
    const fixedBox = await look(fixed);
    const fixedTop = (await fixed.boundingBox()).y;
    await captureReviewScreenshot(page, info, "reference-section");

    await page.goto("/bots");
    const nav = page.locator("caffold-bot-navigator");
    const form = page.locator("caffold-bot-new:visible");
    const choice = form.locator(".choice");
    const composer = form.locator(".task-composer-panel");
    const botMenu = await menuShape(
      nav.getByRole("button", { name: "Bot list actions" }),
      "workspace-list-actions",
    );
    expect(botMenu).toEqual(taskMenu);
    const workspace = await glyph(nav.locator("section .group-icon").first());
    expect(workspace.shape).not.toBe(folder.shape);

    await nav.getByRole("button", { name: "New bot in Office" }).click();
    await expect(choice).toBeVisible();
    expect(await look(choice)).toEqual(fixedBox);
    expect((await choice.boundingBox()).y).toBeCloseTo(fixedTop, 1);
    expect(await glyph(choice.locator(".glyph"))).toEqual(workspace);
    expect(await gap(choice, composer)).toBeCloseTo(spacing, 1);
    await captureReviewScreenshot(page, info, "workspace-fixed");

    await page.goto("/bots/new");
    const label = form.getByText("Workspace", { exact: true });
    const help = form.getByText("Bots in this workspace share a board and files.");
    const toggle = form.locator(".toggle");
    await expect(toggle).toHaveText("Office");
    expect(await look(choice)).toEqual(taskBox);

    const textStart = (locator) => locator.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().x;
    });
    const icon = choice.locator(".workspace-icon svg");
    expect(await glyph(icon)).toEqual(workspace);
    const start = (await icon.boundingBox()).x;
    expect(await textStart(label)).toBeCloseTo(start, 1);
    expect(await textStart(help)).toBeCloseTo(start, 1);

    expect(await gap(label, help)).toBeGreaterThan(0);
    expect(await gap(help, choice)).toBeGreaterThan(0);
    expect(await gap(choice, composer)).toBeCloseTo(spacing, 1);

    await toggle.click();
    const option = form.locator(".option").first();
    expect(await glyph(icon)).toEqual(workspace);
    expect(await glyph(option.locator(".node-glyph"))).toEqual(workspace);
    const face = (locator) => locator.evaluate((el) => getComputedStyle(el).fontFamily);
    expect(await face(option)).toBe(await face(toggle));
    expect(await gap(form.locator(".panel"), composer)).toBeCloseTo(spacing, 1);
    await captureReviewScreenshot(page, info, "workspace-choices");

    await form.getByRole("button", { name: "New workspace" }).click();
    const name = choice.locator("input");
    await expect(name).toBeFocused();
    const long = "Long workspace name ".repeat(15);
    await name.fill(long);
    await name.press("Enter");
    await expect(toggle).toHaveAttribute("title", long);
    expect(await look(choice.locator(".edit"))).toEqual(pencil);
    expect(await form.locator(".path").evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  },
);

test(
  "workspace creation waits for the first message",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const received = [];
    await page.route("**/api/workspaces", (r) => r.fulfill({ json: [] }));
    await page.route("**/api/bots", (r) => {
      received.push(r.request().postDataJSON());
      return r.fulfill({
        status: 409,
        json: { error: { message: "fixture" } },
      });
    });
    await page.goto("/bots/new");
    const form = page.locator("caffold-bot-new");
    await expect(form.locator(".choice")).toContainText("My workspace");
    await form.getByRole("button", { name: "Rename workspace" }).click();
    await form.locator(".choice input").fill("Release");
    await form.locator(".choice input").press("Enter");
    expect(received).toHaveLength(0);
    await expect(form.locator(".choice")).toContainText("Release");
    await expect(form.locator(".chooser")).toBeVisible();
    expect(
      await form
        .locator(".chooser")
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await captureReviewScreenshot(page, info, "workspace-new");
    const prompt = form.locator('textarea[name="prompt"]');
    await prompt.fill("Plan the release");
    await prompt.press("Enter");
    await expect.poll(() => received.length).toBe(1);
    expect(received[0]).toMatchObject({
      workspaceName: "Release",
      titleSource: "Plan the release",
    });
  },
);

test("the workspace plus follows the Section plus on selection and a second press", {
  tag: ["@desktop", "@webkit"]
}, async ({ page }) => {
  const reference = { ...task, botId: undefined, cwd: "project", cwdPath: "project" };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([reference]) }),
  );

  async function selectTwice(button) {
    await expect(button).toHaveAttribute("aria-current", "false");
    await button.click();
    await expect(button).toHaveAttribute("aria-current", "page");
    const first = page.url();
    await button.click();
    await page.mouse.move(1, 1);
    await page.locator(".task-workspace-surface").evaluate((surface) => surface.focus());
    const style = await button.evaluate((element) => {
      const { backgroundColor, borderColor, width, height } = getComputedStyle(element);
      return { backgroundColor, borderColor, width, height };
    });
    return { sameAddress: page.url() === first, current: await button.getAttribute("aria-current"), style };
  }

  await page.goto("/tasks");
  const section = await selectTwice(page.locator("caffold-active-task-section .section-open").first());
  await page.goto("/bots");
  const workspace = await selectTwice(page.locator("caffold-bot-navigator .section-open"));
  expect(section).toMatchObject({ sameAddress: true, current: "page" });
  expect(workspace).toEqual(section);
  await page.goBack();
  await expect(page).toHaveURL("/bots");
});

test("the workspace name and chevron fold one section without leaving the bot", {
  tag: ["@desktop", "@webkit"]
}, async ({ page }) => {
  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const nav = page.locator("caffold-bot-navigator");
  const prompt = page.locator('caffold-bot-detail textarea[name="prompt"]:visible');
  await prompt.fill("Still talking to this bot");
  const fold = nav.locator(".group button[aria-expanded]");
  await nav.getByText("Office", { exact: true }).click();
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(nav.locator(".members .open")).toHaveCount(0);
  await expect(nav.locator(".group caffold-conversation-status-chip")).toHaveAttribute("data-status", "running");
  await expect(page).toHaveURL(`/bots/${botId}`);

  await page.evaluate((rows) => window.__botListSource.emit("bot-list-snapshot", rows), grouped([
    task,
    { ...task, botId: "review-bot", taskId: "review", title: "Review" },
    { ...task, botId: "notes-bot", taskId: "notes", title: "Notes", unseen: true },
  ]));
  await expect(nav.locator(".group .task-unseen-complete")).toBeVisible();
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await fold.locator(".group-chevron").click();
  await expect(nav.locator(".members .open")).toHaveCount(3);
  await fold.locator(".group-icon").click();
  await fold.press("Enter");
  await expect(fold).toHaveAttribute("aria-expanded", "true");
  await expect(prompt).toHaveValue("Still talking to this bot");
});

test("the workspace plus opens New bot alongside Board, Files, Automation and Info", {
  tag: ["@all-viewports", "@webkit"]
}, async ({ page }, info) => {
  const path = `/workspaces/${workspaceId}`;
  await page.route(`**/api${path}/files-root`, (route) =>
    route.fulfill({ json: { path: "src/planner" } }),
  );
  await page.goto("/bots");
  const nav = page.locator("caffold-bot-navigator");
  const add = nav.getByRole("button", { name: "New bot in Office" });
  await add.click();
  await expect(page).toHaveURL(`${path}/new`);
  const header = page.locator("caffold-bot-header");
  const create = header.getByRole("button", { name: "New bot", exact: true });
  const automation = header.locator("caffold-bot-automation .tool");
  const details = header.getByRole("button", { name: "Workspace", exact: true });
  const prompt = page.locator('caffold-bot-new:visible textarea[name="prompt"]');
  await expect(create).toHaveAttribute("aria-pressed", "true");
  await expect(header.getByRole("heading")).toHaveText("Office");
  await expect(page.locator(".bot-new-header:visible")).toHaveCount(0);
  await expect(automation).toBeVisible();
  await expect(details).toBeVisible();
  await expect(header.getByRole("button", { name: "Conversation" })).toHaveCount(0);
  await captureReviewScreenshot(page, info, "workspace-new-tab");
  await prompt.fill("Draft for this workspace");
  await publishSchedules(page, [schedules()[0]]);
  await automation.click();
  await expect(header.locator(".schedule").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(header.locator(".schedule").first()).toBeHidden();
  await automation.press("Enter");
  await expect(header.locator(".schedule .condition").first()).toContainText(task.title);
  await expect(header.locator(".history")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(automation).toBeFocused();

  for (const name of ["Board", "Files"]) {
    await header.getByRole("button", { name, exact: true }).click();
    await expect(page).toHaveURL(`${path}/${name.toLowerCase()}`);
    await expect(automation).toBeVisible();
    await expect(details).toBeVisible();
    await expect(prompt).toHaveCount(0);
    await create.click();
    await expect(page).toHaveURL(`${path}/new`);
    await expect(prompt).toHaveValue("Draft for this workspace");
  }

  await details.press("Enter");
  await expect(header.locator(".info .title")).toHaveText("Office");
  await expect(header.getByRole("button", { name: "Rename workspace" })).toBeEnabled();
  await expect(header.getByRole("button", { name: "Delete workspace" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(details).toBeFocused();
  await expect(page.locator("caffold-floating-conversation:visible")).toHaveCount(0);
});

test("a new workspace tab starts with its own draft and selects only its own plus", {
  tag: ["@desktop", "@webkit"]
}, async ({ page }) => {
  const groups = [...grouped([task]), { workspaceId: "empty", name: "Next", bots: [] }];
  await page.route("**/api/workspaces", (route) => route.fulfill({ json: groups }));
  await page.goto("/bots");
  const nav = page.locator("caffold-bot-navigator");
  const office = nav.getByRole("button", { name: "New bot in Office" });
  const next = nav.getByRole("button", { name: "New bot in Next" });
  const form = page.locator("caffold-bot-new:visible");
  const prompt = form.locator('textarea[name="prompt"]');
  await prompt.fill("General draft");
  await office.click();
  await expect(prompt).toHaveValue("");
  await prompt.fill("Only in Office");
  await page.locator("caffold-bot-header").getByRole("button", { name: "Board", exact: true }).click();
  await expect(nav).toBeHidden();
  await page.locator("caffold-bot-header").getByRole("button", { name: "New bot", exact: true }).click();
  await expect(office).toHaveAttribute("aria-current", "page");
  await expect(prompt).toHaveValue("Only in Office");

  await next.click();
  await expect(page).toHaveURL("/workspaces/empty/new");
  await expect(next).toHaveAttribute("aria-current", "page");
  await expect(office).toHaveAttribute("aria-current", "false");
  await expect(prompt).toHaveValue("");
  await nav.getByRole("button", { name: "Bot list actions" }).click();
  await nav.getByRole("button", { name: "New bot", exact: true }).click();
  await expect(form.locator(".toggle")).toHaveText("Next");
  await expect(prompt).toHaveValue("General draft");
  await expect(next).toHaveAttribute("aria-current", "false");
});

test("workspace creation from the group plus fixes membership", { tag: ["@all-viewports", "@webkit"] }, async ({ page }) => {
  const groups = [
    { workspaceId: "empty", name: "Empty room", bots: [] },
    ...grouped([task]),
  ];
  await page.route("**/api/workspaces", (r) => r.fulfill({ json: groups }));
  await page.goto("/bots");
  const form = page.locator("caffold-bot-new:visible");
  const nav = page.locator("caffold-bot-navigator");
  await expect(nav.getByText("No bots yet")).toBeVisible();
  await nav.getByRole("button", { name: "New bot in Office" }).click();
  await expect(page).toHaveURL(`/workspaces/${workspaceId}/new`);
  await page.reload();
  await expect(form.locator(".choice")).toHaveText("Office");
  await expect(form.locator(".choice button, .choice input")).toHaveCount(0);
  await expect(form.locator(".choice")).toHaveCSS("border-color", "rgba(0, 0, 0, 0)");

  const created = [];
  const prompts = [];
  await page.route("**/api/bots", (route) => {
    created.push(route.request().postDataJSON());
    return route.fulfill({ json: { workspaceId, detail: { ...detail, events: [] } } });
  });
  await page.route(`**/api/tasks/${taskId}/prompts`, (route) => {
    prompts.push(route.request().postDataJSON());
    return route.fulfill({ json: {
      taskId, turnId: "first", userMessageId: "first-message", steered: false,
    } });
  });
  const prompt = form.locator('textarea[name="prompt"]');
  await prompt.fill("Start in Office");
  await page.evaluate((rows) => window.__botListSource.emit("bot-list-snapshot", rows), [
    { ...groups[1], name: "Renamed" }, groups[0],
  ]);
  await expect(form.locator(".choice")).toHaveText("Renamed");
  await expect(prompt).toHaveValue("Start in Office");
  expect(created).toHaveLength(0);
  await prompt.press("Enter");
  await expect(page).toHaveURL(`/bots/${botId}`);
  await expect.poll(() => prompts.length).toBe(1);
  expect(prompts[0].prompt).toBe("Start in Office");
  expect(created).toHaveLength(1);
  expect(created[0]).toMatchObject({ workspaceId, titleSource: "Start in Office" });
  expect(created[0]).not.toHaveProperty("workspaceName");
  await expect(page.locator("caffold-bot-header").getByRole("button", { name: "Conversation" })).toHaveAttribute("aria-pressed", "true");
});

test("workspace creation from the menu defaults to the first group on the list", { tag: ["@all-viewports", "@webkit"] }, async ({ page }) => {
  const groups = [
    { workspaceId: "empty", name: "Empty room", bots: [] },
    ...grouped([task]),
  ];
  await page.route("**/api/workspaces", (r) => r.fulfill({ json: groups }));
  await page.goto("/bots");
  const nav = page.locator("caffold-bot-navigator");
  const form = page.locator("caffold-bot-new");
  await expect(
    nav.getByRole("button", { name: "New bot in Empty room" }),
  ).toBeVisible();
  await nav.getByRole("button", { name: "Bot list actions" }).click();
  await nav.getByRole("button", { name: "New bot", exact: true }).click();
  const toggle = form.locator(".choice .toggle");
  await expect(toggle).toHaveText("Empty room");
  await toggle.click();
  await expect(form.locator(".option")).toHaveText(["Empty room", "Office", "New workspace"]);
  await form.getByRole("button", { name: "Office", exact: true }).click();
  await expect(toggle).toHaveText("Office");
  await expect(toggle).toBeFocused();
  await toggle.press("ArrowDown");
  await expect(form.locator(".option").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await toggle.click();
  await form.getByRole("button", { name: "New workspace", exact: true }).click();
  const name = form.locator(".choice input");
  await expect(name).toBeFocused();
  await name.fill("Release");
  await name.press("Escape");
  await expect(toggle).toHaveText("My workspace");
  await expect(toggle).toBeFocused();
});

test(
  "workspace detail opens without a conversation and renames through the shared form",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const groups = [
      { workspaceId: "empty", name: "Empty room", bots: [] },
      ...grouped([task]),
    ];
    await page.route("**/api/workspaces", (r) => r.fulfill({ json: groups }));
    const edits = [];
    await page.route("**/api/workspaces/empty", (r) => {
      edits.push([r.request().method(), r.request().postDataJSON()]);
      return r.fulfill({ json: null });
    });
    await page.goto("/workspaces/empty/board");
    const header = page.locator("caffold-bot-header");
    await expect(header.getByRole("heading")).toHaveText("Empty room");
    await expect(
      header.getByRole("button", { name: "Conversation" }),
    ).toHaveCount(0);
    await expect(
      page.locator("caffold-floating-conversation:visible"),
    ).toHaveCount(0);
    await page.waitForFunction(
      () => window.__botBoardSource?.context === "empty",
    );
    await page.evaluate(() =>
      window.__botBoardSource.emit("workspace-board-snapshot", {
        workspaceId: "empty",
        issues: [],
        boxes: [],
        lists: [],
        edges: [],
        labels: [],
        labelSections: [],
        tasks: [],
      }),
    );
    await expect(page.locator("caffold-bot-board .empty p")).toHaveText([
      "Bots in this workspace share this board.",
    ]);

    await header.getByRole("button", { name: "New bot", exact: true }).click();
    await expect(page).toHaveURL("/workspaces/empty/new");
    await expect(page.locator("caffold-bot-new:visible .choice")).toHaveText("Empty room");
    await header.getByRole("button", { name: "Board", exact: true }).click();
    await expect(page).toHaveURL("/workspaces/empty/board");
    const infoButton = header.getByRole("button", {
      name: "Workspace",
      exact: true,
    });
    await infoButton.click();
    const menu = header.locator(".info");
    const rename = menu.getByRole("button", { name: "Rename workspace", exact: true });
    const remove = menu.getByRole("button", { name: "Delete workspace", exact: true });
    await expect(rename).toHaveAccessibleDescription(
      "The address and working folder stay the same.",
    );
    await expect(remove).toHaveAccessibleDescription(
      "This also deletes the shared board and files.",
    );

    await rename.click();
    const dialog = header.locator("caffold-form-dialog");
    await expect(dialog).toHaveAttribute("divided", "");
    await expect(dialog.locator('[slot="description"]')).toHaveText(
      "The workspace address and folder stay the same.",
    );
    await expect(dialog.locator("input")).toHaveValue("Empty room");
    await expect(dialog.locator("input")).toBeFocused();
    await captureReviewScreenshot(page, info, "workspace-rename");
    await page.keyboard.press("Escape");
    await expect(formDialogWindow(dialog)).toBeFocused();
    await expect(dialog.locator("input")).toHaveValue("Empty room");
    await page.keyboard.press("Escape");
    await expect(infoButton).toBeFocused();
    await infoButton.click();
    await rename.click();
    await dialog.locator("input").fill("Release");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect.poll(() => edits).toEqual([["PATCH", { name: "Release" }]]);
    groups[0].name = "Release";
    await page.evaluate(
      (rows) => window.__botListSource.emit("bot-list-snapshot", rows),
      groups,
    );
    await expect(
      header.getByRole("heading", { name: "Release", exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL("/workspaces/empty/board");
    await infoButton.click();
    await remove.click();
    await expect(dialog).toContainText("entire shared folder");
    await expect(formDialogWindow(dialog)).toBeFocused();
    await expect(dialog).toHaveAttribute("danger", "");
    await page.keyboard.press("Escape");
    expect(edits).toHaveLength(1);

    await infoButton.click();
    await page.evaluate(
      (rows) => window.__botListSource.emit("bot-list-snapshot", rows),
      [
        { ...groups[0], bots: [{ ...task, workspaceId: "empty" }] },
        { ...groups[1], bots: [] },
      ],
    );
    await expect(remove).toBeDisabled();
    await expect(remove).toHaveAccessibleDescription("Move or delete all bots first.");
  },
);

test(
  "workspace change shows linked schedules and filters the bot's automation",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    const groups = [
      { workspaceId: "empty", name: "Next", bots: [] },
      ...grouped([task]),
    ];
    await page.route("**/api/workspaces", (r) => r.fulfill({ json: groups }));
    const moves = [];
    const preview = { workspaceId, schedules: [["daily", "Release check"]] };
    await page.route("**/api/bots/*/workspace", (r) => {
      if (r.request().method() === "POST") {
        moves.push(r.request().postDataJSON());
        return r.fulfill({ json: null });
      }
      return r.fulfill({ json: preview });
    });
    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, detail);
    const header = page.locator("caffold-bot-header");
    const infoButton = header.getByRole("button", { name: "Bot details" });
    await page.waitForFunction(
      () => window.__botScheduleListSource?.readyState === 1,
    );
    await page.evaluate(
      ({ workspaceId, botId }) =>
        window.__botScheduleListSource.emit(
          "workspace-schedule-list-snapshot",
          {
            workspaceId,
            schedules: [
              { botId, scheduleId: "daily", name: "Release check" },
              { botId: "other", scheduleId: "weekly", name: "Other" },
            ],
          },
        ),
      { workspaceId, botId },
    );
    await infoButton.click();
    await header.getByRole("button", { name: "Delete bot" }).click();
    await expect(header.locator("caffold-form-dialog")).toContainText(
      "Upcoming schedules · 1",
    );
    await page.keyboard.press("Escape");
    await infoButton.click();
    const move = header.getByRole("button", { name: "Move bot", exact: true });
    await expect(move).toHaveAccessibleDescription("Move this bot to another workspace.");
    await move.click();
    const dialog = header.locator("caffold-form-dialog");
    await expect(dialog).toContainText("Release check");
    await expect(formDialogWindow(dialog)).toBeFocused();
    await expect(dialog.locator("dd")).toHaveText("Office");
    await expect(dialog.locator(".impact")).toContainText("board and files in Next");
    await captureReviewScreenshot(page, info, "workspace-move");
    await dialog.getByRole("button", { name: "Move to Next" }).click();
    await expect.poll(() => moves).toEqual([{ workspaceId: "empty", preview }]);
  },
);

test(
  "shared automation identifies the owner without offering a bot's run history",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    await page.goto(`/workspaces/${workspaceId}/board`);
    const [row] = schedules();
    await publishSchedules(page, [row]);
    const automation = page.locator("caffold-bot-automation");
    await automation.locator(".tool").click();
    await expect(automation.locator(".history")).toHaveCount(0);
    await expect(automation.locator(".schedule .condition").first()).toContainText(task.title);
    await automation.locator(".schedule").click();
    await expect(automation.locator(".details dd").first()).toHaveText(task.title);
    await expect(automation.locator("caffold-markdown-preview")).toHaveAttribute("data-render-state", "markdown");
    await captureReviewScreenshot(page, info, "workspace-schedule");
    await page.keyboard.press("Escape");
    await expect(automation.locator(".tool")).toBeFocused();
  },
);

test("workspace reorder keeps the visible group and exposes only its own handles", {
  tag: ["@all-viewports", "@webkit"]
}, async ({ page }, info) => {
  const groups = Array.from({ length: 40 }, (_, i) => ({
    workspaceId: `workspace-${i}`,
    name: `Room ${i}`,
    bots: [{ ...task, workspaceId: `workspace-${i}`, botId: `bot-${i}`, taskId: `task-${i}` }],
  }));
  await page.route("**/api/workspaces", (route) => route.fulfill({ json: groups }));
  await page.goto("/bots");
  const nav = page.locator("caffold-bot-navigator");
  const anchor = nav.locator("section").nth(4);
  const offset = await anchor.evaluate((group) => {
    const list = group.parentElement;
    const offset = () => group.getBoundingClientRect().top - list.getBoundingClientRect().top;
    list.scrollTop = offset() + 1;
    return offset();
  });
  const current = () => anchor.evaluate((group) =>
    group.getBoundingClientRect().top - group.parentElement.getBoundingClientRect().top,
  );

  await activateActionHintIntoPopover(page, "Bot list actions");
  const choices = popoverActionHintDialog(page);
  const badge = choices.getByLabel("Reorder workspaces");
  await expect(badge).toBeVisible();
  await page.keyboard.type((await badge.getAttribute("data-action-hint-code")).toLowerCase());
  await expect(choices).toBeHidden();
  await expect(nav.locator(".group .handle")).toHaveCount(40);
  await expect(nav.locator(".members, .section-open")).toHaveCount(0);
  await expect.poll(current).toBeCloseTo(offset, 0);
  await captureReviewScreenshot(page, info, "workspace-order");
  await activateActionHint(page, "Reorder Room 6");
  await expect(nav.getByRole("button", { name: "Reorder Room 6", exact: true })).toBeFocused();
  await activateActionHint(page, "Finish reordering workspaces");
  await expect(nav.locator(".members")).toHaveCount(40);
  await expect.poll(current).toBeCloseTo(offset, 0);
});

test("a refused bot reorder restores the saved rows and keeps the handle focused", {
  tag: ["@server-changes", "@webkit"]
}, async ({ page }) => {
  let refuse;
  const pending = new Promise((resolve) => { refuse = resolve; });
  await page.route("**/api/bots/*/reorder", async (route) => {
    await pending;
    await route.fulfill({ status: 409, json: { error: { message: "fixture" } } });
  });
  await page.goto("/bots");
  await waitForInitialRoute(page);
  const nav = page.locator("caffold-bot-navigator");
  await nav.getByRole("button", { name: "Bot list actions" }).click();
  await nav.getByRole("button", { name: "Reorder bots", exact: true }).click();
  const handles = nav.locator(".members .handle");
  const rows = nav.locator(".members .row");
  await handles.first().press("ArrowDown");
  await expect(rows.nth(1)).toContainText(task.title);
  await expect(handles.first()).toBeDisabled();
  refuse();
  await expect(nav.getByRole("alert")).toContainText("Move wasn't saved");
  await expect(rows.first()).toContainText(task.title);
  await expect(handles.first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(nav.getByRole("alert")).toHaveCount(0);
  await expect(nav.getByRole("button", { name: "Bot list actions" })).toBeFocused();
});

test("workspace order and folding keep each member with its group", { tag: ["@desktop", "@phone", "@webkit"] }, async ({ page }) => {
  const groups = [...grouped([task]), { workspaceId: "empty", name: "Next", bots: [] }];
  await page.route("**/api/workspaces", (r) => r.fulfill({ json: groups }));
  const moves = [];
  await page.route("**/api/workspaces/*/reorder", (r) => {
    moves.push([new URL(r.request().url()).pathname, r.request().postDataJSON()]);
    groups.reverse();
    return r.fulfill({ json: null });
  });
  await page.goto("/bots");
  const nav = page.locator("caffold-bot-navigator");
  await nav.locator(".group [aria-expanded]").first().click();
  await expect(nav.locator(".members .row")).toHaveCount(0);
  await page.reload();
  await expect(nav.locator(".group [aria-expanded]")).toHaveAttribute("aria-expanded", "false");
  await expect(nav.locator(".members .row")).toHaveCount(0);
  await nav.getByRole("button", { name: "Bot list actions" }).click();
  await nav.getByRole("button", { name: "Reorder workspaces", exact: true }).click();
  await expect(nav.locator(".members, .group-chevron, .section-open")).toHaveCount(0);
  await expect(nav.getByRole("button", { name: "Finish reordering workspaces" })).toHaveAttribute("aria-pressed", "true");
  const groupsInOrder = nav.locator("section > .group");
  await groupsInOrder.first().locator(".handle").press("ArrowDown");
  await expect(groupsInOrder.last()).toContainText("Office");
  await expect(groupsInOrder.last().locator(".handle")).toBeFocused();
  await page.keyboard.press("Escape");
  await nav.locator(".group [aria-expanded]").last().click();
  await expect(nav.locator("section").last().locator(".members .row")).toContainText(task.title);
  expect(moves).toEqual([[`/api/workspaces/${workspaceId}/reorder`, { beforeWorkspaceId: null }]]);
});

test("workspace deletion returns to the list even when the snapshot arrives first", { tag: ["@desktop", "@phone", "@webkit"] }, async ({ page }) => {
  const groups = [{ workspaceId: "empty", name: "Next", bots: [] }, ...grouped([task])];
  await page.route("**/api/workspaces", (r) => r.fulfill({ json: groups }));
  let deleted = 0;
  await page.route("**/api/workspaces/empty", async (r) => {
    expect(r.request().method()).toBe("DELETE");
    ++deleted;
    groups.shift();
    await page.evaluate(
      (rows) => window.__botListSource.emit("bot-list-snapshot", rows),
      groups,
    );
    await r.fulfill({ json: null });
  });
  await page.goto("/workspaces/empty/board");
  const header = page.locator("caffold-bot-header");
  await header.getByRole("button", { name: "Workspace", exact: true }).click();
  await header.getByRole("button", { name: "Delete workspace" }).click();
  await header.locator("caffold-form-dialog").getByRole("button", { name: "Delete workspace" }).click();
  await expect(page).toHaveURL("/bots");
  expect(deleted).toBe(1);
  await expect(page.locator("caffold-bot-navigator .workspace")).toHaveText("Office");
});

test(
  "preview titles request one separate window by click, Enter and Action Hint",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }) => {
    const previewId = "6372ad50-48da-4ba3-a689-b0228e4a33ef";
    const url = `https://studio.example.ts.net:8444/${previewId}/`;
    await page.route(`**/api/bots/${botId}/previews`, (route) =>
      route.fulfill({
        json: [{ previewId, title: "Calendar", description: "", url }],
      }),
    );
    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, { ...detail, previewCount: 1 });
    const header = page.locator("caffold-bot-header");
    await header.locator('[popovertarget="info"]').click();
    await header.getByRole("button", { name: "Web previews (1)" }).click();
    const link = header.getByRole("link", { name: "Calendar" });
    await expect(link).toHaveAttribute("href", url);
    await expect(link).toHaveAttribute("rel", "noreferrer");

    await page.context().route(url, (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Calendar</title>" }),
    );
    const clicked = page.waitForEvent("popup");
    await link.click();
    const preview = await clicked;
    await expect(preview).toHaveTitle("Calendar");
    await expect(preview).toHaveURL(url);
    expect(await preview.evaluate(() => window.opener)).toBeNull();
    expect(await preview.evaluate(() => document.referrer)).toBe("");
    await preview.close();

    const entered = page.waitForEvent("popup");
    await link.press("Enter");
    await (await entered).close();

    await page.keyboard.press("f");
    const hint = actionHintDialog(page).getByLabel(/ — Calendar$/);
    await expect(hint).toBeVisible();
    const hinted = page.waitForEvent("popup");
    await page.keyboard.type(
      (await hint.getAttribute("data-action-hint-code")).toLowerCase(),
    );
    await (await hinted).close();
    await expect(actionHintDialog(page)).toBeHidden();
    await expect(link).toBeVisible();
  },
);

test(
  "bot previews open a shared list, confirm deletion and restore focus",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page, browserName }, testInfo) => {
    const path = `**/api/bots/${botId}/previews`;
    const id = "6372ad50-48da-4ba3-a689-b0228e4a33ef";
    const url = `https://studio.example.ts.net:8444/${id}/`;
    let rows = [
      {
        previewId: id,
        title: "Calendar",
        description: "Loading options ".repeat(5),
        url,
      },
    ];
    let reads = 0;
    await page.route(path, (route) => {
      reads++;
      return route.fulfill({ json: rows });
    });
    await page.route(`${path}/${id}`, (route) => {
      expect(route.request().method()).toBe("DELETE");
      rows = [];
      return route.fulfill({ json: { previewId: id, filesRemoved: true } });
    });

    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, { ...detail, previewCount: 1 });
    const header = page.locator("caffold-bot-header");
    const trigger = header.locator('[popovertarget="info"]');
    await trigger.click();
    const action = header.getByRole("button", { name: "Web previews (1)" });
    const count = action.getByText("(1)", { exact: true });
    const muted = await action
      .locator(".description")
      .evaluate((el) => getComputedStyle(el).color);
    await expect(count).toHaveCSS("color", muted);
    await expect(action.locator(".label")).not.toHaveCSS("color", muted);
    await expect(action.locator('svg path[d="M2 8h20"]')).toHaveCount(1);
    await expect(action.locator("svg")).toBeVisible();
    expect(reads).toBe(0);
    await action.press("Enter");

    const list = header.locator("caffold-preview-dialog");
    const link = list.getByRole("link", { name: "Calendar" });
    await expect(link).toHaveAttribute("href", url);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link.locator("svg.external")).toBeVisible();

    const copy = list.locator("caffold-copy-value");
    const copyButton = copy.getByRole("button");
    const remove = list.getByRole("button", { name: /Delete.*Calendar/ });
    await expect(copy).toHaveJSProperty("value", url);
    await expect(copyButton).toHaveAccessibleName(/Copy Link to .*Calendar/);
    await expect(copyButton).toHaveText("");
    await expect(remove).toHaveText("Delete");

    // Measure in one frame while the sheet slides in. A wrapping description
    // must leave Delete at the title, not halfway down the row.
    const layout = await list.locator(".list article").evaluate((row) => {
      const title = row.querySelector("a").getBoundingClientRect();
      const icon = row
        .querySelector("caffold-copy-value")
        .getBoundingClientRect();
      const button = row.querySelector("button");
      const remove = button.getBoundingClientRect();
      const center = (rect) => rect.top + rect.height / 2;
      return {
        inline: title.right < icon.left && icon.right < remove.left,
        copyOffset: Math.abs(center(icon) - center(title)),
        deleteOffset: Math.abs(center(remove) - center(title)),
        fits:
          row.scrollWidth <= row.clientWidth &&
          button.scrollWidth <= button.clientWidth,
      };
    });
    expect(layout.inline).toBe(true);
    expect(layout.fits).toBe(true);
    if (browserName === "chromium") {
      expect(layout.copyOffset).toBeLessThan(1);
      expect(layout.deleteOffset).toBeLessThan(1);
    }

    const port = list.locator(".list");
    const singleHeight = await port.evaluate((node) => node.clientHeight);
    expect(singleHeight).toBeGreaterThan(
      await port.locator("article").evaluate((row) => row.offsetHeight),
    );
    await captureReviewScreenshot(page, testInfo, "preview-list");

    if (testInfo.project.name === "desktop") {
      await page
        .context()
        .grantPermissions(["clipboard-read", "clipboard-write"]);

      await link.focus();
      await page.keyboard.press("Tab");
      await expect(copyButton).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(copyButton).toHaveAttribute("data-copy-state", "copied");
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(url);

      await page.keyboard.press("Tab");
      await expect(remove).toBeFocused();
      await page.keyboard.press("f");
      const hints = actionHintDialog(page);
      await expect(hints.getByLabel(/Delete.*Calendar/)).toBeVisible();
      await page.keyboard.press("Escape");
    }

    await remove.click();
    const confirmation = formDialog(page, { name: /Delete.*Calendar/ });
    await expect(confirmation.getByText(/All files/)).toBeVisible();
    await expect(formDialogWindow(confirmation)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(remove).toBeFocused();
    expect(rows.length).toBe(1);

    await remove.click();
    await confirmation
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(confirmation).toBeHidden();
    await expect(port).toBeFocused();
    expect(reads).toBe(1);
    await page.evaluate((state) => {
      window.__caffoldTaskSse.source(state.taskId).emit("task-state", state);
    }, { taskId, task, revision: 2, previewCount: 0 });
    await expect(list.getByText("No web previews yet")).toBeVisible();
    expect(reads).toBe(2);
    expect(await port.evaluate((node) => node.clientHeight)).toBe(singleHeight);

    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(header.getByRole("button", { name: "Move bot" })).toBeVisible();
    await expect(header.locator("#preview-label")).toHaveCount(0);
    expect(reads).toBe(2);
  },
);

test(
  "bot previews keep long titles, failed deletes and unavailable links distinct",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page, browserName }, testInfo) => {
    if (testInfo.project.name === "phone") {
      await page.addInitScript(() =>
        localStorage.setItem(
          "caffold:settings",
          JSON.stringify({ interfaceScalePercent: 90 }),
        ),
      );
    }

    const path = `**/api/bots/${botId}/previews`;
    const rows = Array.from({ length: 10 }, (_, i) => {
      const previewId = `6372ad50-48da-4ba3-a689-b0228e4a33e${i}`;
      return {
        previewId,
        title: i ? "LongTitle".repeat(14) + i : "First",
        description: "Calendar comparison ".repeat(4),
        url: i ? `http://localhost:5179/${previewId}/` : null,
      };
    });
    await page.route(path, (route) => route.fulfill({ json: rows }));
    await page.route(`${path}/${rows[0].previewId}`, (route) =>
      route.fulfill({ status: 500, json: { error: { message: "busy" } } }),
    );

    await page.goto(`/bots/${botId}`);
    await emitTaskDetailBootstrap(page, { ...detail, previewCount: rows.length });
    const header = page.locator("caffold-bot-header");
    await header.locator('[popovertarget="info"]').click();
    await header.getByRole("button", { name: "Web previews (10)" }).click();
    const list = header.locator("caffold-preview-dialog");
    await expect(list.getByRole("link")).toHaveCount(9);
    await expect(list.locator("caffold-copy-value")).toHaveCount(9);

    await list.getByRole("button", { name: /Delete.*First/ }).click();
    await formDialog(page, { name: /Delete.*First/ })
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(list.getByRole("alert")).toBeVisible();
    await expect(
      list.getByRole("button", { name: /Delete.*First/ }),
    ).toBeFocused();

    await setPageDisplayLocale(page, "ar");
    await expect(list.getByRole("heading")).toHaveText("معاينات الويب");
    const arabicDelete = list.getByRole("button", { name: /حذف.*First/ });
    await expect(arabicDelete).toHaveAttribute("title", /حذف.*First/);
    await expect(arabicDelete).toHaveText("حذف");
    const copy = list.locator("caffold-copy-value").first().getByRole("button");
    await expect(copy).toHaveAccessibleName(/انسخ رابط .*LongTitle/);
    await expect(copy).toHaveAttribute("title", /انسخ رابط .*LongTitle/);

    // The inline icon's hit area extends beyond its visible bounds.
    if (browserName === "chromium") {
      const remove = list.getByRole("button", { name: /حذف.*LongTitle/ }).first();
      const deleteBox = await remove.boundingBox();
      const copyBox = await copy.boundingBox();
      const linkBox = await list.getByRole("link").first().boundingBox();
      expect(deleteBox.x + deleteBox.width).toBeLessThanOrEqual(copyBox.x);
      expect(copyBox.x + copyBox.width).toBeLessThanOrEqual(linkBox.x);
    }

    const port = list.locator(".list");
    expect(
      await port.evaluate(
        (node) =>
          node.scrollWidth <= node.clientWidth &&
          node.scrollHeight > node.clientHeight,
      ),
    ).toBe(true);
    await list.getByRole("link").last().scrollIntoViewIfNeeded();
    await expect(list.getByRole("link").last()).toBeInViewport();
    await captureReviewScreenshot(page, testInfo, "preview-rtl");

    await page.keyboard.press("Escape");
    await header.locator('[popovertarget="info"]').click();
    await expect(header.locator("#preview-description")).toContainText("هذا الروبوت");
  },
);
