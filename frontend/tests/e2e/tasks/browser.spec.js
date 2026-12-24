import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import {
  actionHintDialog,
  activateActionHint,
  activateActionHintIntoPopover,
  enterActionHints,
  popoverActionHintDialog,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import { formDialog } from "../support/form-dialog.js";
import {
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";

// The fixture supplies its own Task gateway and host settings on every navigation.
test.use({ serviceWorkers: "block" });

const id = "3f9c2a71-5b0e-4d8a-9c41-7e2b6d0f18a3";
const origin = "https://accounts.example.test";
const request = {
  id,
  origin,
  status: "pending",
  delivery: { state: "pending" },
  keypad: false,
};

const portalViewport = { width: 1000, height: 650 };
const portal = readFileSync(
  new URL("../fixtures/browser-portal.html", import.meta.url),
  "utf8",
);

async function openPortal(context, mode = "") {
  const site = await context.newPage();
  await site.setViewportSize(portalViewport);
  await site.route(origin + "/**", (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: portal }),
  );

  await site.goto(origin + "/portal" + mode);
  // Load can fire before the first frame, and Chromium fails a screenshot of a
  // page that has not painted yet.
  await site.waitForFunction(
    () => performance.getEntriesByType("paint").length > 0,
  );
  return site;
}

// The fixture site's actual pixels travel as a frame; neither the site's DOM
// nor a keyboard or pointer forwarding surface is mounted in the application.
async function siteFrame(context, mode = "") {
  const site = await openPortal(context, mode);
  const frame = (await site.screenshot({ type: "jpeg", quality: 95 })).toString(
    "base64",
  );
  await site.close();
  return frame;
}

// Password dialog tests that use a single frame can encode it directly
// without depending on a screenshot of a second page.
async function blankFrame(page) {
  return page.evaluate(({ width, height }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas.toDataURL("image/jpeg").split(",")[1];
  }, portalViewport);
}

const taskId = "browser-portal";
const browserPath = `/tasks/${taskId}/browser`;

async function installBrowserTask(page, displayLocale = "ko") {
  await installBrowserDefaults(page);
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({
      json: {
        name: "Caffold",
        icon: "default",
        icons: [],
        displayLocale,
      },
    }),
  );
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);

  const time = 1_767_450_000_000;
  const task = {
    id: taskId,
    taskId,
    title: "프로젝트 포털 로그인",
    preview: "업무 프로필로 포털을 열어 주세요.",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: time,
    updatedMs: time,
    recencyMs: time,
    unseen: false,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  };

  const events = [
    {
      id: "portal:prompt",
      taskId,
      type: "user_message",
      summary: "User message",
      payload: {
        turnId: "portal",
        itemId: "prompt",
        text: "업무 프로필로 포털을 열어 주세요.",
      },
      position: { anchorMs: time, index: 0 },
      observedMs: time,
    },
    {
      id: "portal:answer",
      taskId,
      type: "assistant_message",
      summary: "Assistant message",
      payload: {
        turnId: "portal",
        itemId: "answer",
        phase: "final",
        text: "포털의 로그인 화면을 열었습니다. 작업 상세 정보에서 브라우저를 볼 수 있습니다.",
      },
      position: { anchorMs: time + 1000, index: 0 },
      observedMs: time + 1000,
    },
    {
      id: "portal:done",
      taskId,
      type: "turn_completed",
      summary: "Completed",
      payload: { turnId: "portal", status: "completed" },
      position: { anchorMs: time + 2000, index: 0 },
      observedMs: time + 2000,
    },
  ];

  const detail = {
    taskId,
    browserPrepared: true,
    task,
    events,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
  };

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${taskId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: detail }),
  );
  return detail;
}

async function installStream(page, initial) {
  let message = initial;
  let viewer;
  let connections = 0;
  const fromViewer = [];

  await page.routeWebSocket(`**/api${browserPath}/stream*`, (socket) => {
    connections++;
    viewer = socket;
    socket.onMessage((event) => fromViewer.push(event));
    socket.send(JSON.stringify(message));
  });

  return {
    fromViewer,
    get connections() {
      return connections;
    },

    publish(next) {
      message = next;
      viewer.send(JSON.stringify(next));
    },

    close() {
      viewer.close();
    },
  };
}

test(
  "opens Browser view from the initial Task details hints without a tab lookup",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page, context }, testInfo) => {
    const detail = await installBrowserTask(page);
    const lookups = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api" + browserPath) {
        lookups.push(request.url());
      }
    });
    await installStream(page, {
      kind: "frame",
      origin,
      data: await siteFrame(context),
      request: null,
    });

    await page.goto(`/tasks/${taskId}`);
    await emitTaskDetailBootstrap(page, detail);
    const details = page.locator("caffold-task-detail-info:visible .task-detail-popover");
    await details.evaluate((popover) => {
      popover.addEventListener("beforetoggle", () => {
        requestAnimationFrame(() => {
          window.firstDetailsHeight = popover.getBoundingClientRect().height;
        });
      }, { once: true });
    });

    const hints = await enterActionHints(page);
    const opener = hints.getByLabel(/작업 상세 정보,/);
    const code = await opener.getAttribute("data-action-hint-code");
    await page.keyboard.type(code.toLowerCase());

    await expect(details).toBeVisible();

    const browser = popoverActionHintDialog(page).getByRole("button", {
      name: / — 브라우저 보기$/,
    });
    await expect(browser).toBeVisible();
    expect((await details.boundingBox()).height).toBe(await page.evaluate(() => window.firstDetailsHeight));
    await captureReviewScreenshot(page, testInfo, "browser-task-details-hints", {
      clip: await details.boundingBox(),
    });

    const browserCode = await browser.getAttribute("data-action-hint-code");
    await page.keyboard.type(browserCode.toLowerCase());
    await expect(page).toHaveURL(new RegExp(browserPath + "$"));
    await expect(page.locator("caffold-browser-view img")).toBeVisible();
    expect(lookups).toEqual([]);
  },
);

test(
  "keeps the open popover stable when this Task first prepares its browser",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    const detail = await installBrowserTask(page, "en");
    detail.browserPrepared = false;
    await page.goto(`/tasks/${taskId}`);
    await emitTaskDetailBootstrap(page, detail);

    await activateActionHintIntoPopover(page, /Task details,/);
    const popover = page.locator(".task-detail-popover:popover-open");
    const hints = popoverActionHintDialog(page);
    const link = popover.getByRole("link", { name: "Browser view" });
    const badge = hints.getByRole("button", { name: / — Browser view$/ });
    await expect(hints.getByRole("button", { name: / — Copy Task ID$/ })).toBeVisible();
    await expect(link).toHaveCount(0);
    await expect(badge).toHaveCount(0);

    const before = await popover.boundingBox();
    await page.evaluate((state) => {
      window.__caffoldTaskSse.source(state.taskId).emit("task-state", state);
    }, {
      taskId,
      task: detail.task,
      revision: 2,
      browserPrepared: true,
    });
    const actions = popover.locator("caffold-task-detail-info-actions");
    await expect.poll(() => actions.evaluate((element) => element.snapshot.browserPrepared)).toBe(true);
    await expect(link).toHaveCount(0);
    expect(await popover.boundingBox()).toEqual(before);
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();

    await activateActionHintIntoPopover(page, /Task details,/);
    await expect(link).toBeVisible();
    await expect(badge).toBeVisible();
  },
);

test(
  "keeps watching after the last tab closes and shows the next one",
  { tag: "@server-changes" },
  async ({ page }, testInfo) => {
    const detail = await installBrowserTask(page);
    const stream = await installStream(page, { kind: "empty", request: null });
    await page.goto(`/tasks/${taskId}`);
    await emitTaskDetailBootstrap(page, detail);
    const info = page.locator("caffold-task-detail-info:visible .task-detail-info-button");
    const link = page.getByRole("link", { name: "브라우저 보기" });
    await info.click();
    await link.click();

    const view = page.locator("caffold-browser-view");
    const status = view.locator("main").getByRole("status");
    await expect(status).toHaveText("현재 열린 탭이 없습니다.");
    await expect(
      view.getByRole("heading", { name: "브라우저 보기" }),
    ).toBeVisible();
    await expect(view.locator(".address")).toHaveCount(0);
    await expect(view.getByRole("button")).toHaveCount(1);
    await captureReviewScreenshot(page, testInfo, "browser-empty");

    const empty = { kind: "empty", request: null };
    const data = await blankFrame(page);
    stream.publish({ kind: "frame", origin, data, request: null });
    await expect(view.locator("img")).toBeVisible();
    await expect(view.locator(".origin")).toHaveText(origin);
    await expect(status).toHaveCount(0);

    stream.publish(empty);
    await expect(status).toHaveText("현재 열린 탭이 없습니다.");
    await expect(view.locator("img")).toHaveCount(0);
    expect(stream.connections).toBe(1);

    stream.close();
    await view.getByRole("button", { name: "다시 연결" }).click();
    await expect(status).toHaveText("현재 열린 탭이 없습니다.");
    expect(stream.connections).toBe(2);

    await setPageDisplayLocale(page, "en");
    await expect(status).toHaveText("There are no open tabs.");
    await expect(view.getByRole("button", { name: "Close" })).toHaveAttribute("title", "Close");
    await setPageDisplayLocale(page, "ko");

    await view.getByRole("button", { name: "닫기" }).click();
    await info.click();
    await expect(link).toBeVisible();
  },
);

test(
  "a page dialog's text covers only the lower part of the last frame",
  { tag: "@all-viewports" },
  async ({ page, context }, testInfo) => {
    const detail = await installBrowserTask(page);
    const data = await siteFrame(context);
    const frame = { kind: "frame", origin, data, request: null };
    const stream = await installStream(page, frame);
    await page.goto(browserPath);
    await emitTaskDetailBootstrap(page, detail);

    const view = page.locator("caffold-browser-view");
    const image = view.locator("img");
    const status = view.locator("main").getByRole("status");
    const dialog = status.locator(".dialog");
    await expect(image).toBeVisible();
    const boxes = () =>
      Promise.all(
        [image, view.locator(".heading"), view.locator(".address")].map(
          (part) => part.boundingBox(),
        ),
      );
    const before = await boxes();
    const pane = await view.locator("main").boundingBox();

    const text = `Delete these 3 files?\n\n${"reports/2026/quarterly-summary.csv ".repeat(6)}`;
    stream.publish({ kind: "waiting", dialog: text, request: null });
    await expect(status).toContainText("페이지에 확인창이 떠 있습니다.");
    await expect(dialog).toHaveText(text, { useInnerText: true });
    expect(await boxes()).toEqual(before);
    expect((await dialog.boundingBox()).y).toBeGreaterThan(pane.y);
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    await captureReviewScreenshot(page, testInfo, "browser-dialog");

    // Text taller than the pane stays off the header and its Close button.
    stream.publish({
      kind: "waiting",
      dialog: "Row\n".repeat(200),
      request: null,
    });
    await expect(dialog).toContainText("Row");
    expect(await status.boundingBox()).toMatchObject({
      y: pane.y,
      height: pane.height,
    });

    stream.publish(frame);
    await expect(status).toHaveCount(0);
    expect(await boxes()).toEqual(before);
  },
);

test(
  "consecutive page dialogs replace their text and lead back to the page",
  { tag: "@server-changes" },
  async ({ page }) => {
    const detail = await installBrowserTask(page, "ar");
    const waiting = { kind: "waiting", dialog: "Delete it?", request: null };
    const stream = await installStream(page, waiting);
    await page.goto(browserPath);
    await emitTaskDetailBootstrap(page, detail);

    const view = page.locator("caffold-browser-view");
    const status = view.locator("main").getByRole("status");
    const dialog = status.locator(".dialog");
    await expect(dialog).toHaveText("Delete it?");
    await expect(dialog).toHaveCSS("direction", "ltr");
    await expect(view.locator("img")).toHaveCount(0);

    stream.publish({ ...waiting, dialog: "Done" });
    await expect(dialog).toHaveText("Done");
    stream.publish({ ...waiting, dialog: "" });
    await expect(dialog).toHaveCount(0);
    await expect(status).toHaveText("تعرض الصفحة مربع حوار.");

    const data = await blankFrame(page);
    stream.publish({ kind: "frame", origin, data, request: null });
    await expect(view.locator("img")).toBeVisible();
    await expect(status).toHaveCount(0);

    // The agent closes the tab while a dialog is open, then opens another.
    stream.publish(waiting);
    await expect(dialog).toHaveText("Delete it?");
    stream.publish({ kind: "empty", request: null });
    await expect(status).toHaveText("لا توجد علامات تبويب مفتوحة حاليًا.");
    await expect(view.locator("img")).toHaveCount(0);
    stream.publish(waiting);
    await expect(dialog).toHaveText("Delete it?");
    expect(stream.connections).toBe(1);

    stream.close();
    await expect(dialog).toHaveCount(0);
    await view.getByRole("button", { name: "إعادة الاتصال" }).click();
    await expect(dialog).toHaveText("Delete it?");
    expect(stream.connections).toBe(2);
  },
);

test(
  "a page dialog puts away the password form and leaves its request pending",
  { tag: "@server-changes" },
  async ({ page }) => {
    const detail = await installBrowserTask(page);
    const data = await blankFrame(page);
    const frame = { kind: "frame", origin, data, request };
    const stream = await installStream(page, frame);
    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);

    const view = page.locator("caffold-browser-view");
    const field = view.locator("#password");
    const enter = view.getByRole("button", { name: "비밀번호 입력" });
    await field.fill("fixture-only");

    const waiting = { kind: "waiting", dialog: "Continue?", request: null };
    stream.publish(waiting);
    await expect(field).toBeHidden();
    await expect(enter).toHaveCount(0);

    stream.publish(frame);
    await expect(enter).toBeVisible();
    await expect(field).toBeHidden();
    await enter.click();
    await expect(field).toBeVisible();
    await expect(field).toHaveValue("");

    stream.publish(waiting);
    const status = view.locator("main").getByRole("status");
    await expect(status).toContainText("Continue?");
    stream.publish({ kind: "ended", request: { ...request, status: "expired" } });
    await expect(status).toContainText("만료");
    await expect(view.locator("img")).toHaveCount(0);
  },
);

test(
  "opens the selected tab from Task details and returns to the Task in history",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page, context }, testInfo) => {
    const detail = await installBrowserTask(page);
    const data = await siteFrame(context);
    const stream = await installStream(page, {
      kind: "frame",
      origin,
      data,
      request: null,
    });

    await page.goto("/");
    await page.goto(`/tasks/${taskId}`);
    await emitTaskDetailBootstrap(page, detail);

    const info = page.locator(
      "caffold-task-detail-info:visible .task-detail-info-button",
    );
    await info.click();
    const link = page.getByRole("link", { name: "브라우저 보기" });
    await expect(link).toBeVisible();
    await captureReviewScreenshot(page, testInfo, "browser-task-details");

    const details = page.locator(
      "caffold-task-detail-info .task-detail-popover:popover-open",
    );
    await captureReviewScreenshot(
      page,
      testInfo,
      "browser-task-details-popover",
      { clip: await details.boundingBox() },
    );

    await link.click();
    await expect(page).toHaveURL(new RegExp(browserPath + "$"));
    const view = page.locator("caffold-browser-view");
    await expect(view.locator("img")).toBeVisible();
    const workspace = page.locator("caffold-task-workspace");
    await expect(workspace.locator(".task-workspace-master-pane")).toBeHidden();
    await expect(workspace.locator(".task-workspace-side-pane-toggle")).toBeHidden();
    await expect(workspace.locator("caffold-task-workspace-navigation")).toBeHidden();
    await expect(workspace.locator("caffold-detail-header")).toBeHidden();
    await expect(workspace.locator(".floating-conversation-open")).toBeVisible();
    expect(await view.boundingBox()).toEqual(await workspace.boundingBox());
    await expect(view.locator(".origin")).toHaveText(origin);
    await captureReviewScreenshot(page, testInfo, "browser-watch");

    await view.locator("img").click({ force: true });
    expect(stream.fromViewer).toEqual([]);

    await view.getByRole("button", { name: "닫기" }).click();
    await expect(page).toHaveURL(new RegExp("/tasks/" + taskId + "$"));

    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(view).toHaveCount(0);

    await page.goForward();
    await expect(page).toHaveURL(new RegExp("/tasks/" + taskId + "$"));
  },
);

test(
  "sends a follow-up from the floating conversation without restarting the browser stream",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page, context }, testInfo) => {
    const detail = await installBrowserTask(page);
    const frame = { kind: "frame", origin, data: await siteFrame(context), request: null };
    const stream = await installStream(page, frame);
    const sent = Promise.withResolvers();
    await page.route(`**/api/tasks/${taskId}/prompts`, (route) => {
      sent.resolve(route.request().postDataJSON().prompt);
      return route.fulfill({
        json: { taskId, turnId: "orders", userMessageId: "orders-prompt", steered: false },
      });
    });

    await page.goto(browserPath);
    await emitTaskDetailBootstrap(page, detail);
    const view = page.locator("caffold-browser-view");
    const image = view.locator("img");
    await expect(image).toBeVisible();
    const before = await image.boundingBox();

    const open = page.getByRole("button", { name: "대화 표시" });
    await open.click();
    const card = page.locator(".floating-conversation-card");
    const header = card.locator(".floating-conversation-header");
    await expect(header).toBeFocused();
    const task = page.locator("caffold-task-detail");
    await expect(task.getByText(/포털의 로그인 화면/)).toBeVisible();
    expect(await image.boundingBox()).toEqual(before);
    await captureReviewScreenshot(page, testInfo, "browser-conversation");

    const prompt = task.getByRole("textbox", { name: "후속 프롬프트" });
    await prompt.fill("가장 최근 주문을 열어 주세요.");
    await task.getByRole("button", { name: "프롬프트 보내기" }).click();
    expect(await sent.promise).toBe("가장 최근 주문을 열어 주세요.");
    await expect(prompt).toHaveValue("");

    const next = await siteFrame(context, "?confirm");
    stream.publish({ ...frame, origin: "https://orders.example.test", data: next });
    await expect(view.locator(".origin")).toHaveText("https://orders.example.test");
    await expect(image).toHaveAttribute("src", "data:image/jpeg;base64," + next);
    await expect(card).toBeVisible();
    await header.click();
    await expect(open).toBeFocused();
    expect(await image.boundingBox()).toEqual(before);
    await expect(page).toHaveURL(new RegExp(browserPath + "$"));
    expect(stream.connections).toBe(1);
  },
);

test(
  "marks a finished turn seen only when the floating conversation opens in Browser view",
  { tag: "@server-changes" },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page, "en");
    await installStream(page, {
      kind: "frame",
      origin,
      data: await siteFrame(context),
      request: null,
    });
    const marks = [];
    await page.route(`**/api/tasks/${taskId}/seen`, (route) => {
      marks.push(route.request().method());
      return route.fulfill({ json: { ...detail.task, unseen: false } });
    });

    await page.goto(browserPath);
    await emitTaskDetailBootstrap(page, detail);
    const open = page.getByRole("button", { name: /Show the conversation/ });
    await expect(open).toBeVisible();
    await page.evaluate((state) => {
      window.__caffoldTaskSse.source(state.taskId).emit("task-state", state);
    }, {
      taskId,
      task: { ...detail.task, unseen: true },
      revision: 2,
      browserPrepared: true,
    });

    await expect(open).toHaveAttribute("data-unseen", "");
    expect(marks).toEqual([]);

    await open.click();
    await expect(page.locator(".floating-conversation-header")).toBeFocused();
    await expect.poll(() => marks).toEqual(["PUT"]);
  },
);

test(
  "an incoming request leaves the floating conversation alone until the person opens its link",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page, context }, testInfo) => {
    const detail = await installBrowserTask(page);
    const inputPath = browserPath + "?request=" + id;
    const answer = detail.events.find((event) => event.type === "assistant_message");
    answer.payload.text = `포털에 로그인하려면 [비밀번호 입력](${inputPath})을 눌러 주세요.`;
    const frame = { kind: "frame", origin, data: await siteFrame(context), request: null };
    const stream = await installStream(page, frame);
    await page.goto(browserPath);
    await emitTaskDetailBootstrap(page, detail);

    const open = page.getByRole("button", { name: "대화 표시" });
    await expect(open).toBeVisible();
    expect(await activateActionHint(page, "대화 표시")).toBe("C");
    const header = page.locator(".floating-conversation-header");
    await expect(header).toBeFocused();
    const prompt = page.getByRole("textbox", { name: "후속 프롬프트" });
    await prompt.fill("로그인 후에 주문 내역을 보여 줘.");
    await expect(prompt).toBeFocused();

    stream.publish({ ...frame, request });
    const view = page.locator("caffold-browser-view");
    const lock = view.getByRole("button", { name: "비밀번호 입력" });
    await expect(lock).toBeVisible();
    const dialog = formDialog(page, { name: "비밀번호 입력" });
    await expect(dialog).toBeHidden();
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue("로그인 후에 주문 내역을 보여 줘.");
    await captureReviewScreenshot(page, testInfo, "browser-conversation-request");

    await page.getByRole("link", { name: "비밀번호 입력" }).click();
    await expect(page).toHaveURL((url) => url.pathname + url.search === inputPath);
    await expect(dialog.getByLabel("비밀번호", { exact: true })).toBeFocused();
    await captureReviewScreenshot(page, testInfo, "browser-conversation-password");
    await page.keyboard.press("Escape");
    const later = dialog.getByRole("button", { name: "나중에" });
    await expect(later).toBeFocused();

    await page.keyboard.press("f");
    const hints = actionHintDialog(page);
    const defer = hints.getByRole("button", { name: / — 나중에$/ });
    await expect(defer).toBeVisible();
    await expect(hints.getByRole("button", { name: /대화 접기|프롬프트 보내기/ })).toHaveCount(0);
    const code = await defer.getAttribute("data-action-hint-code");
    await page.keyboard.type(code.toLowerCase());
    await expect(dialog).toBeHidden();
    await expect(lock).toBeFocused();

    await view.getByRole("button", { name: "닫기" }).click();
    await expect(view).toHaveCount(0);
    await expect(prompt).toBeVisible();
    await expect(prompt).toHaveValue("로그인 후에 주문 내역을 보여 줘.");
  },
);

test(
  "the viewer never toggles the Task list and restores its size and collapse choice",
  { tag: ["@desktop", "@foldable"] },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page);
    await installStream(page, {
      kind: "frame",
      origin,
      data: await siteFrame(context),
      request: null,
    });

    await page.goto(`/tasks/${taskId}`);
    await emitTaskDetailBootstrap(page, detail);
    const list = page.locator(".task-workspace-master-pane");
    const divider = page.locator(
      ".task-workspace-master-detail > caffold-pane-resizer",
    );
    const toggle = page.locator(".task-workspace-side-pane-toggle");
    const info = page.locator("caffold-task-detail-info:visible .task-detail-info-button");
    const link = page.getByRole("link", { name: "브라우저 보기" });
    const view = page.locator("caffold-browser-view");
    await expect(list).toBeVisible();
    await divider.press("Home");
    await expect(divider).toHaveAttribute("aria-valuenow", "280");
    const size = await list.boundingBox();

    await info.click();
    await link.click();
    await expect(view.locator("img")).toBeVisible();
    await expect(divider).toBeHidden();
    await page.keyboard.press("Meta+KeyB");
    await view.getByRole("button", { name: "닫기" }).click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await list.boundingBox()).toEqual(size);

    await toggle.click();
    await expect(list).toBeHidden();
    await info.click();
    await link.click();
    await expect(view.locator("img")).toBeVisible();
    await page.keyboard.press("Control+Shift+KeyB");
    await page.goBack();
    await expect(info).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(list).toBeHidden();
  },
);

test(
  "the address stays in place as the first frame arrives and the controls line up with Task details",
  { tag: "@all-viewports" },
  async ({ page, context }, testInfo) => {
    const detail = await installBrowserTask(page);
    const data = await siteFrame(context);
    const connected = Promise.withResolvers();
    await page.routeWebSocket(`**/api${browserPath}/stream*`, (socket) => {
      connected.resolve(socket);
    });

    await page.goto(`/tasks/${taskId}`);
    await emitTaskDetailBootstrap(page, detail);
    const info = page.locator(
      "caffold-task-detail-info:visible .task-detail-info-button",
    );
    const terminal = page.locator(
      "caffold-detail-header:visible caffold-task-detail-terminal button",
    );
    await expect(info).toBeVisible();
    await expect(terminal).toBeVisible();
    const infoBox = await info.boundingBox();
    const terminalBox = await terminal.boundingBox();

    await info.click();
    await page.getByRole("link", { name: "브라우저 보기" }).click();
    const socket = await connected.promise;
    const view = page.locator("caffold-browser-view");
    const address = view.locator(".address");
    const text = address.locator(".origin");
    await expect(address).toBeVisible();
    await expect(text).toBeEmpty();
    await expect(address.locator("caffold-copy-value")).toHaveCount(0);

    const bounds = await address.boundingBox();
    const globe = await view.locator(".heading svg").boundingBox();
    const title = view.locator(".heading h2");
    const width = page.viewportSize().width;
    const rem = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    if (testInfo.project.name === "phone") {
      await expect(title).toBeHidden();
      expect(bounds.x - globe.x - globe.width).toBeCloseTo(0.75 * rem, 1);
    } else {
      await expect(title).toHaveText("브라우저 보기");
      await expect(title).toBeVisible();
      expect(globe.x).toBeCloseTo(0.75 * rem, 1);
      expect(bounds.width).toBeCloseTo(24 * rem, 1);
      expect(bounds.x + bounds.width / 2).toBeCloseTo(width / 2, 1);
    }
    await captureReviewScreenshot(page, testInfo, "browser-connecting");

    socket.send(JSON.stringify({ kind: "frame", origin, data, request }));
    await expect(text).toHaveText(origin);
    await expect(view.getByRole("dialog")).toBeHidden();
    expect(await address.boundingBox()).toEqual(bounds);

    const lock = view.getByRole("button", { name: "비밀번호 입력" });
    const close = view.getByRole("button", { name: "닫기" });
    const lockBox = await lock.boundingBox();
    const closeBox = await close.boundingBox();
    expect(lockBox.x).toBeCloseTo(terminalBox.x, 1);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(lockBox.x);
    expect(lockBox.width).toBe(terminalBox.width);
    expect(lockBox.height).toBe(terminalBox.height);
    expect(closeBox.x).toBeCloseTo(infoBox.x, 1);
    expect(closeBox.width).toBe(infoBox.width);
    expect(closeBox.height).toBe(infoBox.height);

    if (testInfo.project.name === "phone") {
      const icon = await close.locator("svg").boundingBox();
      expect(globe.x).toBeCloseTo(width - icon.x - icon.width, 1);
    }
  },
);

test(
  "the title hides at the workspace boundary without pushing the address off center",
  { tag: "@foldable" },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page);
    await installStream(page, {
      kind: "frame",
      origin,
      data: await siteFrame(context),
      request: null,
    });
    await page.goto(browserPath);
    await emitTaskDetailBootstrap(page, detail);

    const view = page.locator("caffold-browser-view");
    const title = view.locator(".heading h2");
    const address = view.locator(".address");
    await expect(address.locator(".origin")).toHaveText(origin);

    const rem = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    const boundary = 48 * rem;
    await page.setViewportSize({ width: boundary, height: 704 });
    await expect(title).toBeVisible();
    const wide = await address.boundingBox();
    expect(wide.width).toBeCloseTo(24 * rem, 1);
    expect(wide.x + wide.width / 2).toBeCloseTo(boundary / 2, 1);

    await page.setViewportSize({ width: boundary - 1, height: 704 });
    await expect(title).toBeHidden();
    const narrow = await address.boundingBox();
    expect(narrow.width).toBe(wide.width);
    expect(narrow.x + narrow.width / 2).toBeCloseTo((boundary - 1) / 2, 1);
  },
);

test(
  "the lock alone moves on a steady green surface and respects reduced motion",
  { tag: ["@desktop", "@phone", "@webkit"] },
  async ({ page, context }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const detail = await installBrowserTask(page);
    await installStream(page, {
      kind: "frame",
      origin,
      data: await siteFrame(context),
      request,
    });
    await page.goto(`/tasks/${taskId}`);
    await emitTaskDetailBootstrap(page, detail);

    const info = page.locator(
      "caffold-task-detail-info:visible .task-detail-info-button",
    );
    const color = await info.evaluate((button) => getComputedStyle(button).color);
    await info.click();
    await page.getByRole("link", { name: "브라우저 보기" }).click();

    const view = page.locator("caffold-browser-view");
    const lock = view.getByRole("button", { name: "비밀번호 입력" });
    const icon = lock.locator("svg");
    await expect(icon).toHaveCSS("animation-duration", "2s");
    await expect(icon).toHaveCSS("animation-iteration-count", "infinite");
    await expect(lock).toHaveCSS("animation-name", "none");
    const swings = await icon.evaluate((svg) => {
      const [motion] = svg.getAnimations();
      return motion.effect.getKeyframes().map(({ computedOffset, transform }) => [
        Math.round(computedOffset * motion.effect.getTiming().duration),
        transform,
      ]);
    });
    expect(swings).toEqual([
      [0, "rotate(0deg)"],
      [120, "rotate(-8deg)"],
      [240, "rotate(8deg)"],
      [360, "rotate(-4deg)"],
      [480, "rotate(4deg)"],
      [600, "rotate(0deg)"],
      [2000, "rotate(0deg)"],
    ]);

    const fill = await lock.evaluate((button) => getComputedStyle(button, "::before").backgroundColor);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(icon).toHaveCSS("animation-name", "none");
    expect(await lock.evaluate((button) => getComputedStyle(button, "::before").backgroundColor)).toBe(fill);

    await lock.click();
    await expect(view.getByRole("button", { name: "제출" })).toHaveCSS("background-color", fill);
    const eye = view.getByRole("button", { name: "비밀번호 표시" });
    await expect(eye).toHaveCSS("color", color);
    await view.getByRole("button", { name: "나중에" }).click();

    const close = view.getByRole("button", { name: "닫기" });
    await expect(lock).toHaveCSS("color", color);
    await expect(close).toHaveCSS("color", color);
  },
);

test(
  "the address and its Copy action follow the selected site and display language",
  { tag: "@server-changes" },
  async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const detail = await installBrowserTask(page);
    const data = await siteFrame(context);
    const frame = { kind: "frame", origin, data, request: null };
    const stream = await installStream(page, frame);

    await page.goto(browserPath);
    await emitTaskDetailBootstrap(page, detail);
    const view = page.locator("caffold-browser-view");
    const address = view.locator(".address");
    const text = address.locator(".origin");
    await expect(text).toHaveText(origin);
    await expect(address).toHaveAccessibleName("사이트 주소");

    await activateActionHint(page, /사이트 주소 복사$/);
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(origin);

    const next = "https://portal.example.test:8443";
    stream.publish({ ...frame, origin: next });
    await expect(text).toHaveText(next);

    await setPageDisplayLocale(page, "en");
    await expect(address).toHaveAccessibleName("site address");
    await expect(view.locator(".heading h2")).toHaveText("Browser view");
    const copy = view.getByRole("button", { name: "Copy site address" });
    await expect(copy).toHaveAttribute("title", "Copy site address");
    await copy.click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(next);

    stream.publish({ ...frame, origin: "null" });
    await expect(view.locator("img")).toBeVisible();
    await expect(text).toBeEmpty();
    await expect(view.locator("caffold-copy-value")).toHaveCount(0);

    const hints = await enterActionHints(page);
    await expect(hints.getByRole("button", { name: / — Close$/ })).toBeVisible();
    await expect(
      hints.getByRole("button", { name: /site address/i }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");

    expect(stream.fromViewer).toEqual([]);
  },
);

test(
  "Action Hints skip the address and Scroll mode moves only overflowing text",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page);
    const data = await siteFrame(context);
    const frame = { kind: "frame", origin, data, request: null };
    const stream = await installStream(page, frame);
    await page.goto(browserPath);
    await emitTaskDetailBootstrap(page, detail);

    const view = page.locator("caffold-browser-view");
    const text = view.locator(".origin");
    const copy = view.getByRole("button", { name: "사이트 주소 복사" });
    const scroll = page.locator(
      "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
    );
    await expect(text).toHaveText(origin);
    await expect(view.locator(".address").getByRole("textbox")).toHaveCount(0);
    await text.click();
    await expect(text).not.toBeFocused();

    const hints = await enterActionHints(page);
    await expect(hints.getByLabel(/ — 사이트 주소 복사$/)).toBeVisible();
    await expect(hints.getByLabel(/ — 사이트 주소$/)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(hints).toBeHidden();
    await page.keyboard.press("s");
    await expect(scroll).toBeHidden();

    const longOrigin = `https://${"international-accounts.".repeat(5)}example.test`;
    stream.publish({ ...frame, origin: longOrigin });
    await expect(text).toHaveText(longOrigin);
    const copyBox = await copy.boundingBox();
    await page.keyboard.press("s");
    await expect(scroll).toBeVisible();
    await expect(scroll).toContainText("사이트 주소");
    const textBox = await text.boundingBox();
    const scrollBox = await scroll.boundingBox();
    expect(scrollBox.y).toBeGreaterThanOrEqual(textBox.y + textBox.height);

    await page.keyboard.press("l");
    await expect
      .poll(() => text.evaluate((el) => el.scrollLeft))
      .toBeGreaterThan(0);
    expect(await copy.boundingBox()).toEqual(copyBox);

    await page.keyboard.press("h");
    await expect.poll(() => text.evaluate((el) => el.scrollLeft)).toBe(0);

    await page.keyboard.press("f");
    await expect(hints.getByLabel(/ — 사이트 주소 복사$/)).toBeVisible();
    await expect(hints.getByLabel(/ — 사이트 주소$/)).toHaveCount(0);
    await expect(scroll).toBeHidden();
  },
);

test(
  "new frames from the same site preserve the address selection and horizontal scroll",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page);
    const longOrigin = `https://${"international-accounts.".repeat(5)}example.test`;
    const frame = {
      kind: "frame",
      origin: longOrigin,
      data: await siteFrame(context),
      request: null,
    };
    const stream = await installStream(page, frame);
    await page.goto(browserPath);
    await emitTaskDetailBootstrap(page, detail);

    const view = page.locator("caffold-browser-view");
    const address = view.locator(".origin");
    await expect(address).toHaveText(longOrigin);
    const offset = await address.evaluate((element) => {
      const text = document
        .createTreeWalker(element, NodeFilter.SHOW_TEXT)
        .nextNode();
      const end = text.length;
      const start = end - "example.test".length;
      window.getSelection().setBaseAndExtent(text, start, text, end);
      element.scrollLeft = element.scrollWidth;
      return element.scrollLeft;
    });
    expect(offset).toBeGreaterThan(0);

    const data = await siteFrame(context, "?keypad");
    stream.publish({ ...frame, data });
    await expect(view.locator("img")).toHaveAttribute(
      "src",
      "data:image/jpeg;base64," + data,
    );
    const selection = await address.evaluate((element) => ({
      text: window.getSelection().toString(),
      offset: element.scrollLeft,
    }));
    expect(selection).toEqual({ text: "example.test", offset });
  },
);

test(
  "defers and reopens a masked input and submits once to the original request",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page, context }, testInfo) => {
    const detail = await installBrowserTask(page);
    const data = await siteFrame(context);
    const frame = { kind: "frame", origin, data, request: null };
    const stream = await installStream(page, frame);

    const result = {
      ...request,
      status: "applied",
      delivery: { state: "accepted", turnId: "test", messageId: "result" },
    };
    const posts = [];
    await page.route(`**/api${browserPath}/requests/${id}`, (route) => {
      posts.push({
        method: route.request().method(),
        body: route.request().postDataJSON(),
      });
      return route.fulfill({ json: result });
    });

    await page.goto(browserPath);
    await emitTaskDetailBootstrap(page, detail);
    const view = page.locator("caffold-browser-view");
    await expect(view.locator("img")).toBeVisible();
    const address = view.locator(".address");
    const bounds = await address.boundingBox();

    stream.publish({ ...frame, request });
    const dialog = view.getByRole("dialog");
    const field = view.locator("#password");
    const lock = view.getByRole("button", { name: "비밀번호 입력", exact: true });
    await expect(lock).toBeVisible();
    await expect(dialog).toBeHidden();
    await captureReviewScreenshot(page, testInfo, "browser-input-pending");
    await lock.click();
    await expect(dialog).toBeVisible();
    await expect(field).toHaveAttribute("type", "password");
    await field.fill("demo-only");
    await captureReviewScreenshot(page, testInfo, "browser-password");

    await view
      .getByRole("button", { name: "비밀번호 표시", exact: true })
      .click();
    await expect(field).toHaveAttribute("type", "text");

    await view.getByRole("button", { name: "나중에" }).click();
    await expect(dialog).toBeHidden();
    await expect(field).toHaveValue("");

    await expect(lock).toBeVisible();
    expect(await address.boundingBox()).toEqual(bounds);
    await captureReviewScreenshot(page, testInfo, "browser-deferred");

    await activateActionHint(page, "비밀번호 입력");
    await expect(field).toHaveAttribute("type", "password");

    await field.fill("local-only");
    await view.getByRole("button", { name: "제출" }).click();
    await expect(dialog).toBeHidden();
    await expect(lock).toHaveCount(0);
    expect(posts).toEqual([{ method: "POST", body: { value: "local-only" } }]);

    stream.publish({ ...frame, request: result });
    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);
    await expect(view.locator("main").getByRole("status")).toContainText(
      "비밀번호를 입력했습니다",
    );
    await expect(dialog).toBeHidden();
    expect(posts).toHaveLength(1);
    expect(stream.fromViewer).toEqual([]);
  },
);

test(
  "resumes the ordinary stream as soon as the submission confirms delivery",
  { tag: "@server-steady" },
  async ({ page }) => {
    const detail = await installBrowserTask(page, "en");
    const data = await blankFrame(page);
    await page.routeWebSocket(`**/api${browserPath}/stream*`, (socket) => {
      const query = new URL(socket.url()).searchParams;
      const message = {
        kind: "frame",
        origin,
        data,
        request: query.has("request") ? request : null,
      };
      socket.send(JSON.stringify(message));
    });
    await page.route(`**/api${browserPath}/requests/${id}`, (route) =>
      route.fulfill({
        json: {
          ...request,
          status: "applied",
          delivery: { state: "accepted", turnId: "test", messageId: "result" },
        },
      }),
    );

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);
    const view = page.locator("caffold-browser-view");
    const field = view.locator("#password");
    await field.fill("fixture");
    await field.press("Enter");

    await expect(page).toHaveURL(new RegExp(browserPath + "$"));
    await expect(view.locator("img")).toBeVisible();
    await expect(view.getByRole("dialog")).toHaveCount(0);
    await expect(view.locator("main").getByRole("status")).toHaveCount(0);
  },
);

test(
  "keeps watching the home page after a password link and a cross-origin login",
  { tag: "@server-changes" },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page, "en");
    const site = await openPortal(context);
    const home = "https://www.example.test";
    await site.route(origin + "/home", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<script>location.replace("${home}/home")</script>`,
      }),
    );
    await site.route(home + "/home", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body: portal }),
    );

    const loginImage = (await site.screenshot({ type: "jpeg" })).toString(
      "base64",
    );
    const result = { ...request, status: "applied" };
    const pinned = Promise.withResolvers();
    const watching = Promise.withResolvers();
    await page.routeWebSocket(`**/api${browserPath}/stream*`, (socket) => {
      const query = new URL(socket.url()).searchParams;
      if (query.get("request") === id) {
        pinned.resolve(socket);
        socket.send(
          JSON.stringify({ kind: "frame", origin, data: loginImage, request }),
        );
      } else if (!query.has("request")) {
        watching.resolve(socket);
      }
    });
    await page.route(`**/api${browserPath}/requests/${id}`, async (route) => {
      await site.locator("#pin").fill(route.request().postDataJSON().value);
      await route.fulfill({ json: result });
    });

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);
    const view = page.locator("caffold-browser-view");
    const address = view.locator(".origin");
    await expect(address).toHaveText(origin);
    await view.locator("#password").fill("Caffold!42");
    await view.getByRole("button", { name: "Submit" }).click();
    await expect(view.locator("main").getByRole("status")).toHaveText(
      "Caffold entered the password on the site.",
    );
    await expect(site.locator("#pin")).toHaveValue("Caffold!42");

    await site.getByRole("button", { name: "로그인" }).click();
    await expect(site).toHaveURL(home + "/home");
    await expect(
      site.getByRole("heading", { name: "로그인 성공" }),
    ).toBeVisible();
    const data = (await site.screenshot({ type: "jpeg" })).toString("base64");
    await site.close();

    const link = await pinned.promise;
    link.send(
      JSON.stringify({
        kind: "ended",
        request: {
          ...result,
          delivery: { state: "accepted", turnId: "test", messageId: "result" },
        },
      }),
    );
    link.close();

    await expect(page).toHaveURL(new RegExp(browserPath + "$"));
    const viewer = await watching.promise;
    viewer.send(
      JSON.stringify({ kind: "frame", origin: home, data, request: null }),
    );
    await expect(address).toHaveText(home);
    await expect(view.locator("img")).toHaveAttribute(
      "src",
      "data:image/jpeg;base64," + data,
    );
    await expect(view.locator("main").getByRole("status")).toHaveCount(0);

    await page.goBack();
    await expect(page).toHaveURL(new RegExp("/tasks/" + taskId + "$"));
  },
);

test(
  "Escape leaves the password field for dialog Action Hints and closes the dialog from a button",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }) => {
    const detail = await installBrowserTask(page, "en");
    const data = await blankFrame(page);
    const frame = { kind: "frame", origin, data, request };
    await installStream(page, frame);

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);

    const dialog = formDialog(page, { name: "Enter password" });
    const field = dialog.getByLabel("Password", { exact: true });
    await expect(dialog.getByText(origin)).toBeVisible();
    await expect(field).toBeFocused();

    await page.keyboard.type("fixture");
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("button", { name: "Later" })).toBeFocused();
    await expect(field).toHaveValue("fixture");

    await page.keyboard.press("f");
    const hints = actionHintDialog(page);
    const show = hints.getByRole("button", { name: / — Show password$/ });
    await expect(show).toBeVisible();
    await expect(hints.getByRole("button", { name: / — Later$/ })).toBeVisible();
    await expect(hints.getByRole("button", { name: / — Submit$/ })).toBeVisible();

    const code = await show.getAttribute("data-action-hint-code");
    await page.keyboard.type(code.toLowerCase());
    await expect(field).toHaveAttribute("type", "text");
    await expect(field).toHaveValue("fixture");

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    const reopen = page.getByRole("button", { name: "Enter password" });
    await expect(reopen).toBeFocused();

    await reopen.press("Enter");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    await expect(field).toHaveAttribute("type", "password");
  },
);

test(
  "a password suggestion left open outside the app keeps the viewer and dialog hints usable",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }) => {
    const detail = await installBrowserTask(page, "en");
    const data = await blankFrame(page);
    const frame = { kind: "frame", origin, data, request };
    await installStream(page, frame);

    const submissions = [];
    await page.route(`**/api${browserPath}/requests/${id}`, (route) => {
      submissions.push(route.request().postDataJSON());
      return route.fulfill({ json: { ...request, status: "applied" } });
    });

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);

    const dialog = formDialog(page, { name: "Enter password" });
    const field = dialog.getByLabel("Password", { exact: true });
    await expect(field).toBeFocused();

    await page.evaluate(() => {
      const suggestion = document.createElement("div");
      suggestion.popover = "manual";
      document.body.append(suggestion);
      suggestion.showPopover();
    });

    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("button", { name: "Later" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: "Enter password" })).toBeFocused();

    await page.keyboard.press("f");
    const hints = actionHintDialog(page);
    const reopen = hints.getByRole("button", { name: / — Enter password$/ });
    await expect(reopen).toBeVisible();
    const reopenCode = await reopen.getAttribute("data-action-hint-code");
    await page.keyboard.type(reopenCode.toLowerCase());
    await expect(field).toBeFocused();

    await page.keyboard.type("fixture");
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("button", { name: "Later" })).toBeFocused();
    await page.keyboard.press("f");
    const submit = hints.getByRole("button", { name: / — Submit$/ });
    await expect(submit).toBeVisible();
    await expect(field).toHaveValue("fixture");

    const submitCode = await submit.getAttribute("data-action-hint-code");
    await page.keyboard.type(submitCode.toLowerCase());
    await expect(dialog).toBeHidden();
    expect(submissions).toEqual([{ value: "fixture" }]);
    await expect(page.locator("body > :popover-open")).toHaveCount(1);
  },
);

test(
  "reconnecting a password link preserves Later for the same request",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page, "en");
    const data = await siteFrame(context);
    const frame = { kind: "frame", origin, data, request };
    const stream = await installStream(page, frame);

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);

    const view = page.locator("caffold-browser-view");
    const field = view.locator("#password");
    await field.fill("fixture");
    await view.getByRole("button", { name: "Later" }).click();
    await expect(field).toBeHidden();

    stream.close();
    await view.getByRole("button", { name: "Reconnect" }).click();
    const reopen = view.getByRole("button", { name: "Enter password" });
    await expect(reopen).toBeVisible();
    await expect(field).toBeHidden();

    await reopen.click();
    await expect(field).toHaveValue("");
    await view.getByRole("button", { name: "Later" }).click();
    await expect(field).toBeHidden();
  },
);

test(
  "hiding the viewer clears the draft and foregrounding resumes the same stream",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page, "en");
    const data = await siteFrame(context);
    await installStream(page, { kind: "frame", origin, data, request });

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);

    const view = page.locator("caffold-browser-view");
    const field = view.locator("#password");
    await field.fill("fixture");
    await view.getByRole("button", { name: "Show password" }).click();
    await expect(field).toHaveAttribute("type", "text");
    await expect(view.locator("img")).toBeVisible();

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: true,
      });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(view.locator("img")).toHaveCount(0);
    await expect(field).toBeHidden();
    await expect(field).toHaveValue("");

    await page.evaluate(() => {
      delete document.hidden;
      delete document.visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(view.locator("img")).toBeVisible();

    await view.getByRole("button", { name: "Enter password" }).click();
    await expect(field).toHaveAttribute("type", "password");
    await expect(field).toHaveValue("");
  },
);

test(
  "the floating conversation button leaves the delivery notice readable on a narrow screen",
  { tag: "@phone" },
  async ({ page, context }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 600 });
    const detail = await installBrowserTask(page);
    await installStream(page, {
      kind: "frame",
      origin,
      data: await siteFrame(context),
      request: { ...request, status: "applied", delivery: { state: "unconfirmed" } },
    });

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);
    const notice = page.getByText("에이전트에 결과가 전달됐는지 확인할 수 없습니다.");
    const open = page.getByRole("button", { name: "대화 표시" });
    await expect(notice).toBeVisible();
    await expect(open).toBeVisible();
    await captureReviewScreenshot(page, testInfo, "browser-delivery-notice");
    const label = await notice.boundingBox();
    const button = await open.boundingBox();
    expect(label.x + label.width).toBeLessThanOrEqual(button.x);
  },
);

test(
  "a delayed stream update cannot reopen a completed input or erase its delivery result",
  { tag: "@server-changes" },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page, "en");
    const data = await siteFrame(context);
    const frame = { kind: "frame", origin, data, request };
    const stream = await installStream(page, frame);

    const result = {
      ...request,
      status: "applied",
      delivery: { state: "unconfirmed" },
    };
    await page.route(`**/api${browserPath}/requests/${id}`, (route) =>
      route.fulfill({ json: result }),
    );

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);

    const view = page.locator("caffold-browser-view");
    await view.locator("#password").fill("fixture");
    await view.getByRole("button", { name: "Submit" }).click();
    const status = view.locator("main").getByRole("status");
    await expect(status).toContainText("Delivery to the agent is unconfirmed.");
    await expect(view.locator("img")).toBeVisible();

    const delayed = await siteFrame(context, "?confirm");
    stream.publish({ ...frame, data: delayed });
    await expect(view.locator("img")).toHaveAttribute(
      "src",
      "data:image/jpeg;base64," + delayed,
    );
    await expect(
      view.getByRole("button", { name: "Enter password" }),
    ).toHaveCount(0);
    await expect(status).toContainText("Delivery to the agent is unconfirmed.");

    stream.publish({ ...frame, request: { ...request, status: "applied" } });
    await expect(view.locator("img")).toHaveAttribute(
      "src",
      "data:image/jpeg;base64," + data,
    );
    await expect(status).toContainText("Delivery to the agent is unconfirmed.");
  },
);

test(
  "an unconfirmed password submission clears the field and disables resubmission",
  { tag: "@server-steady" },
  async ({ page }) => {
    const detail = await installBrowserTask(page, "en");
    const data = await blankFrame(page);
    const frame = { kind: "frame", origin, data, request };
    await installStream(page, frame);
    await page.route(`**/api${browserPath}/requests/${id}`, (route) =>
      route.abort(),
    );

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);

    const dialog = formDialog(page, { name: "Enter password" });
    const field = dialog.getByLabel("Password", { exact: true });
    const submit = dialog.getByRole("button", { name: "Submit" });

    await field.fill("fixture");
    await dialog.getByRole("button", { name: "Show password" }).click();
    await submit.click();

    await expect(dialog.getByRole("status")).toHaveText(
      "Input could not be confirmed. Check the original tab.",
    );
    await expect(field).toHaveValue("");
    await expect(field).toHaveAttribute("type", "password");
    await expect(submit).toBeDisabled();
  },
);

test(
  "a submission from another viewer clears this draft and later reports delivery",
  { tag: "@server-changes" },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page, "en");
    const data = await siteFrame(context);
    const frame = { kind: "frame", origin, data, request };
    const stream = await installStream(page, frame);

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);
    const view = page.locator("caffold-browser-view");
    const field = view.locator("#password");
    await field.fill("fixture");

    const applying = await siteFrame(context, "?confirm");
    stream.publish({
      ...frame,
      data: applying,
      request: { ...request, status: "applying" },
    });
    await expect(view.locator("img")).toHaveAttribute(
      "src",
      "data:image/jpeg;base64," + applying,
    );
    await expect(field).toBeHidden();
    await expect(field).toHaveValue("");
    await expect(
      view.getByRole("button", { name: "Enter password" }),
    ).toHaveCount(0);

    const result = { ...request, status: "applied" };
    stream.publish({ ...frame, request: result });
    await expect(view.locator("img")).toHaveAttribute(
      "src",
      "data:image/jpeg;base64," + data,
    );
    const status = view.locator("main").getByRole("status");
    await expect(status).toHaveText("Caffold entered the password on the site.");

    stream.publish({
      ...frame,
      request: { ...result, delivery: { state: "rejected" } },
    });
    await expect(status).toContainText("The agent did not accept the result.");
  },
);

test(
  "a late submission response preserves the delivery result already received on the stream",
  { tag: "@server-changes" },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page, "en");
    const data = await siteFrame(context);
    const frame = { kind: "frame", origin, data, request };
    const stream = await installStream(page, frame);

    const posted = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const result = { ...request, status: "applied" };
    await page.route(`**/api${browserPath}/requests/${id}`, async (route) => {
      posted.resolve();
      await reply.promise;
      await route.fulfill({ json: result });
    });

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);

    const view = page.locator("caffold-browser-view");
    const field = view.locator("#password");
    await field.fill("fixture");
    await field.press("Enter");
    await posted.promise;

    const dialog = view.locator("caffold-form-dialog");
    await expect(dialog).toHaveJSProperty("busy", true);
    await expect(field).toHaveValue("");
    await expect(dialog.getByRole("button", { name: "Submit" })).toBeDisabled();

    stream.publish({
      ...frame,
      request: { ...result, delivery: { state: "unconfirmed" } },
    });
    const status = view.locator("main").getByRole("status");
    await expect(status).toContainText("Delivery to the agent is unconfirmed.");

    reply.resolve();
    await expect(dialog).toHaveJSProperty("busy", false);
    await expect(status).toContainText("Delivery to the agent is unconfirmed.");
  },
);

test(
  "reconnects a disconnected stream and shows when a request has expired",
  { tag: "@server-changes" },
  async ({ page, context }) => {
    const detail = await installBrowserTask(page, "en");
    const data = await siteFrame(context);
    const stream = await installStream(page, {
      kind: "frame",
      origin,
      data,
      request: null,
    });

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);
    const view = page.locator("caffold-browser-view");
    await expect(view.locator("img")).toBeVisible();

    stream.close();
    await expect(view.locator("img")).toHaveCount(0);

    await view.getByRole("button", { name: "Reconnect" }).click();
    await expect(view.locator("img")).toBeVisible();

    stream.publish({ kind: "ended", request: null });
    await expect(view.locator("main").getByRole("status")).toContainText("expired");
    await expect(view.getByRole("button", { name: "Reconnect" })).toHaveCount(0);
  },
);

test(
  "a keypad request opens the numeric field and can be deferred",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page, context }, testInfo) => {
    const detail = await installBrowserTask(page);
    const data = await siteFrame(context, "?keypad");
    await installStream(page, {
      kind: "frame",
      origin,
      data,
      request: { ...request, keypad: true },
    });

    await page.goto(browserPath + "?request=" + id);
    await emitTaskDetailBootstrap(page, detail);
    const view = page.locator("caffold-browser-view");
    const field = view.locator("#password");
    await expect(field).toHaveAttribute("inputmode", "numeric");

    await field.fill("12x");
    await view.getByRole("button", { name: "제출" }).click();
    await expect(field).toHaveValue("12x");
    expect(
      await field.evaluate((input) => input.validity.patternMismatch),
    ).toBe(true);

    await view.getByRole("button", { name: "나중에" }).click();
    await expect(field).toBeHidden();
    await expect(view.locator("img")).toBeVisible();
    await captureReviewScreenshot(page, testInfo, "browser-keypad");
  },
);

test(
  "a long site origin leaves the whole frame visible in a scaled RTL viewer",
  { tag: "@all-viewports" },
  async ({ page, context }, testInfo) => {
    const detail = await installBrowserTask(page, "ar");
    await page.addInitScript(() =>
      localStorage.setItem(
        "caffold:settings",
        JSON.stringify({ interfaceScalePercent: 120 }),
      ),
    );

    const shownOrigin = `https://${"international-accounts.".repeat(5)}example.test`;
    const data = await siteFrame(context);
    const frame = { kind: "frame", origin, data, request: null };
    const stream = await installStream(page, frame);

    await page.goto(browserPath);
    await emitTaskDetailBootstrap(page, detail);
    const view = page.locator("caffold-browser-view");
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    const address = view.locator(".address");
    const text = address.locator(".origin");
    await expect(text).toHaveText(origin);

    const bounds = await address.boundingBox();
    stream.publish({ ...frame, origin: shownOrigin });
    await expect(text).toHaveText(shownOrigin);
    await expect(text).toHaveAttribute("dir", "ltr");
    expect(await address.boundingBox()).toEqual(bounds);

    const geometry = await view.evaluate((element) => {
      const header = element.shadowRoot.querySelector("header");
      const field = header.querySelector(".origin");
      const frame = element.shadowRoot.querySelector("img");
      const main = frame.parentElement;

      return {
        headerFits: header.scrollWidth <= header.clientWidth,
        scrollable: field.scrollWidth > field.clientWidth,
        rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
        wholeFrame: getComputedStyle(frame).objectFit,
        width: frame.clientWidth === main.clientWidth,
        height: frame.clientHeight === main.clientHeight,
        touchSize: header.querySelector("button").getBoundingClientRect()
          .height,
      };
    });

    expect(geometry.headerFits).toBe(true);
    expect(geometry.wholeFrame).toBe("contain");
    expect(geometry.width).toBe(true);
    expect(geometry.height).toBe(true);
    expect(geometry.touchSize).toBeGreaterThanOrEqual(24);
    expect(geometry.scrollable).toBe(true);
    if (testInfo.project.name === "phone") {
      expect(bounds.width).toBeLessThan(24 * geometry.rem);
    } else {
      expect(bounds.width).toBeCloseTo(24 * geometry.rem, 1);
      expect(bounds.x + bounds.width / 2).toBeCloseTo(
        page.viewportSize().width / 2,
        1,
      );
    }

    const copy = view.locator("caffold-copy-value button");
    const button = await copy.boundingBox();
    expect(button.x).toBeGreaterThanOrEqual(bounds.x);
    const textBox = await text.boundingBox();
    expect(button.x + button.width).toBeLessThanOrEqual(textBox.x);
    await text.evaluate((field) => {
      field.scrollLeft = field.scrollWidth;
    });
    expect(await copy.boundingBox()).toEqual(button);
    await captureReviewScreenshot(page, testInfo, "browser-long-rtl");
  },
);
