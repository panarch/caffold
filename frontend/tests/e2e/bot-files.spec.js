import { expect, test } from "@playwright/test";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { repositoryPath } from "../repository-paths.mjs";
import {
  activateActionHint, activateActionHintIntoPopover, enterActionHints, popoverActionHintDialog,
} from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { setPageDisplayLocale } from "./support/display-locale.js";
import {
  activeListTask, activeTaskProjection, canonicalTaskState, captureReviewScreenshot,
  emitTaskDetailBootstrap, installEventSourceMock, mockAgentModels,
} from "./support/task-fixtures.js";
import { toneWav } from "./support/wav-fixture.js";

// Keep the bot-list fixture in control across reloads.
test.use({ serviceWorkers: "block" });

const botId = "ticket-bot";
const workspaceId = "ticket-office";
const taskId = "private-conversation";
const files = `/workspaces/${workspaceId}/files?bot=${botId}`;
const task = {
  botId, taskId, title: "🎫 Tickets",
  ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  cwd: "private", cwdPath: "private", relativeCwd: "", worktree: null,
  createdMs: 1, updatedMs: 1, recencyMs: 1, unseen: false,
};
const detail = {
  taskId, task, syncState: "ready", revision: 1, eventRevision: 1,
  events: [], eventsPage: { nextCursor: null }, pendingApprovals: [],
  eventsRange: { from: null, to: null }, historyLoading: false,
};

function office(bot) {
  return {
    workspaceId,
    name: "Office",
    bots: [{ ...activeListTask(bot), botId, workspaceId }],
  };
}

function location(info) {
  const path = `src/planner/bot-${info.testId}-${info.repeatEachIndex}`;
  const cwd = repositoryPath("frontend/tests/e2e/fixtures/home", path);
  return { path, cwd, root: cwd + "/files" };
}

test.beforeEach(async ({ page }, info) => {
  await installBrowserDefaults(page);
  await installEventSourceMock(page, { registryKey: "__botSources", autoOpen: true });
  await mockAgentModels(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => route.fulfill({ json: activeTaskProjection([]) }));
  await page.route(`**/api/tasks/${taskId}`, (route) => route.fulfill({ json: detail }));
  const other = {
    ...activeListTask(task),
    botId: "another",
    workspaceId: "other-office",
    taskId: "other",
    title: "Another bot",
  };
  await page.route(/\/api\/workspaces(?:\?|$)/, (route) =>
    route.fulfill({
      json: [office(task), { workspaceId: other.workspaceId, name: "Other", bots: [other] }],
    }),
  );

  const { path, cwd } = location(info);
  await mkdir(cwd);
  await page.route(`**/api/workspaces/${workspaceId}/files-root`, (route) =>
    route.fulfill({ json: { path: path + "/files" } }));
});

test.afterEach(async ({}, info) => {
  await rm(location(info).cwd, { recursive: true, force: true });
});

test("a ticket opens independently of a pending conversation and returns to the same row", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root + "/Tickets", { recursive: true });
  await Promise.all(Array.from({ length: 64 }, (_, index) =>
    writeFile(root + "/Tickets/" + index + ".txt", "event")));
  await copyFile(repositoryPath("frontend/tests/e2e/fixtures/review-document.pdf"), root + "/Tickets/Friday.pdf");
  const unwanted = [];
  page.on("request", (request) => {
    if (/\/api\/git\/|\/review\?/.test(request.url())) unwanted.push(request.url());
  });

  if (info.project.name === "webkit") await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/bots/${botId}`);
  const header = page.locator("caffold-bot-header");
  await header.getByRole("button", { name: "Files", exact: true }).click();
  await expect(page).toHaveURL(files);
  const pane = page.locator("caffold-bot-files");
  const list = pane.locator("caffold-file-list");
  await list.getByText("Tickets", { exact: true }).click();
  await expect(page).toHaveURL(files);
  const ticket = list.locator('[data-file-tree-path="Tickets/Friday.pdf"]');
  await ticket.scrollIntoViewIfNeeded();
  const scroller = list.locator(".file-tree-scroll");
  const offset = await scroller.evaluate(el => el.scrollTop);
  expect(offset).toBeGreaterThan(0);

  await ticket.click();
  const pdf = pane.locator(".pdf-viewer-page canvas").first();
  await expect(pdf).toBeVisible();
  await expect(page).toHaveURL(files + "&file=Tickets%2FFriday.pdf");
  await expect(pane.locator(".viewer-change-control")).toHaveCount(0);
  const phone = info.project.name === "phone" || info.project.name === "webkit";
  if (phone) {
    await expect(header).toBeHidden();
    await expect(page.locator(".task-workspace-back")).toBeHidden();
  } else {
    await expect(header).toBeVisible();
  }

  if (info.project.name === "foldable") {
    const strip = pane.locator(".split-view-strip");
    await strip.click();
    await expect(ticket).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(strip).toBeFocused();
  }
  if (info.project.name === "desktop") {
    const toggle = page.locator(".task-workspace-side-pane-toggle");
    await toggle.click();
    await expect(list).toBeHidden();
    await toggle.click();
    await expect(list).toBeVisible();
  }

  await captureReviewScreenshot(page, info, "ticket");
  if (phone) await pane.locator(".viewer-close-button").click();
  else await page.goBack();
  await expect(page).toHaveURL(files);
  await expect(ticket).toBeInViewport();
  await expect(ticket).toBeFocused();
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBe(offset);
  await captureReviewScreenshot(page, info, "files");

  await ticket.click();
  await expect(pdf).toBeVisible();
  await page.goBack();
  await expect(ticket).toBeInViewport();
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBe(offset);
  await page.goForward();
  await expect(pdf).toBeVisible();

  expect(unwanted).toEqual([]);
});

test("the list heading stands level with an open file's and takes the same title size", { tag: ["@server-steady", "@webkit"] }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root, { recursive: true });
  await writeFile(root + "/Friday.txt", "event");

  await page.goto(files + "&file=Friday.txt");
  const pane = page.locator("caffold-bot-files");
  await expect(pane.locator("caffold-code-viewer")).toContainText("event");

  const headings = await Promise.all([
    pane.locator("caffold-file-list .file-list-panel > header"),
    pane.locator("caffold-review-file-viewer .viewer-panel > header"),
  ].map(header => header.evaluate(node => ({
    height: node.getBoundingClientRect().height,
    titleSize: getComputedStyle(node.querySelector("h2")).fontSize,
  }))));
  expect(headings[0]).toEqual(headings[1]);
});

test("the subscribed Tasks follow a direct Files visit across views until another bot opens", { tag: "@server-changes" }, async ({ page }) => {
  await page.goto(files);
  const header = page.locator("caffold-bot-header");
  await expect(header.locator('[popovertarget="tasks"]')).toBeVisible();
  await page.waitForFunction((id) => window.__botTaskListSource?.context === id, botId);
  await page.waitForFunction((id) => window.__botScheduleListSource?.context === id, workspaceId);
  await page.evaluate(({ workspaceId, botId }) => {
    window.__firstSchedules = window.__botScheduleListSource;
    window.__firstSchedules.emit("workspace-schedule-list-snapshot", { workspaceId, schedules: [] });
    window.__firstList = window.__botTaskListSource;
    window.__firstList.emit("bot-task-list-snapshot", { botId, sections: [], unsectioned: [] });
  }, { workspaceId, botId });

  await header.locator('[data-segmented-value="conversation"]').click();
  await expect(page).toHaveURL(`/bots/${botId}`);
  await header.locator('[popovertarget="tasks"]').click();
  await expect(header.locator("#tasks")).toContainText("hasn’t subscribed");
  expect(await page.evaluate(() => window.__firstList === window.__botTaskListSource)).toBe(true);
  await header.locator('[popovertarget="automation"]').click();
  await expect(header.locator("#automation")).toContainText("No schedules");
  expect(await page.evaluate(() => window.__firstSchedules === window.__botScheduleListSource)).toBe(true);
  await page.keyboard.press("Escape");

  await page.locator("caffold-bot-navigator .open").getByText("Another bot").click();
  await page.waitForFunction(() => window.__botTaskListSource?.context === "another");
  expect(await page.evaluate(() => window.__firstList.closed)).toBe(true);
  await page.waitForFunction(() => window.__botScheduleListSource?.context === "other-office");
  expect(await page.evaluate(() => window.__firstSchedules.closed)).toBe(true);
  await header.locator('[popovertarget="automation"]').click();
  await expect(header.locator("#automation")).toContainText("Loading");
  await page.keyboard.press("Escape");
  await header.locator('[popovertarget="tasks"]').click();
  await expect(header.locator("#tasks")).toContainText("Loading Tasks");
});

test("the phone header keeps Bot details at the end of the view switch row in both tabs", { tag: "@phone" }, async ({ page }, info) => {
  await page.goto(`/bots/${botId}`);
  const header = page.locator("caffold-bot-header");
  const views = header.locator("caffold-segmented-control");
  const details = header.locator('[popovertarget="info"]');
  const middle = box => box.y + box.height / 2;
  await expect(views).toBeVisible();

  for (const tab of ["conversation", "files"]) {
    if (tab === "files") {
      await views.locator('[data-segmented-value="files"]').click();
      await expect(page).toHaveURL(files);
    }
    for (const [width, locale] of [[390, "ko"], [320, "ar"], [520, "ko"], [521, "ko"]]) {
      await page.setViewportSize({ width, height: 844 });
      await setPageDisplayLocale(page, locale);
      const title = await header.getByRole("heading").boundingBox();
      const tabs = await views.boundingBox();
      const icon = await details.locator("svg").boundingBox();
      const tasks = await header.locator('[popovertarget="tasks"] svg').boundingBox();
      const automation = await header.locator('[popovertarget="automation"] svg').boundingBox();
      const context = JSON.stringify({ tab, width, title, tabs, tasks, automation, icon });
      expect.soft(Math.abs(middle(automation) - middle(icon)), context).toBeLessThan(1);
      expect.soft(Math.abs(middle(tasks) - middle(icon)), context).toBeLessThan(1);
      if (locale === "ar") {
        expect(icon.x + icon.width).toBeLessThan(tasks.x);
        expect(tasks.x + tasks.width).toBeLessThan(automation.x);
        expect(automation.x + automation.width).toBeLessThan(tabs.x);
      } else {
        expect(tasks.x + tasks.width).toBeLessThan(icon.x);
        expect(tabs.x + tabs.width).toBeLessThan(automation.x);
        expect(automation.x + automation.width).toBeLessThan(tasks.x);
      }

      expect.soft(Math.abs(middle(icon) - middle(tabs)), context).toBeLessThan(1);
      if (width > 520) {
        expect.soft(Math.abs(middle(title) - middle(tabs)), context).toBeLessThan(1);
        continue;
      }

      // As in Task detail, Back shares the title row. The second row
      // starts under its icon and ends the same distance from the other edge.
      const back = await page.locator(".task-workspace-back svg").boundingBox();
      const rtl = locale === "ar";
      const start = box => rtl ? width - box.x - box.width : box.x;
      expect.soft(Math.abs(middle(title) - middle(back)), context).toBeLessThan(1);
      expect.soft(tabs.y, context).toBeGreaterThan(title.y + title.height);
      expect.soft(start(tabs), context).toBeCloseTo(start(back), 0);
      expect.soft(width - start(icon) - icon.width, context).toBeCloseTo(start(back), 0);
      if (width === 390) await captureReviewScreenshot(page, info, "header-" + tab);
    }
  }
});

test("the Bot and PDF toolbars align their visible buttons and end with details", { tag: "@all-viewports" }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root);
  await copyFile(repositoryPath("frontend/tests/e2e/fixtures/review-document.pdf"), root + "/Ticket.pdf");
  await page.goto(files + "&file=Ticket.pdf");
  const pane = page.locator("caffold-bot-files");
  await expect(pane.locator(".pdf-viewer-page canvas").first()).toBeVisible();

  const header = page.locator("caffold-bot-header");
  const zoom = pane.locator(".viewer-zoom-button");
  const details = pane.locator(".file-details-button");
  await captureReviewScreenshot(page, info, "bot-pdf");
  const bounds = (control, frame = false) => control.evaluate((element, frame) => {
    const rect = element.getBoundingClientRect();
    const inset = frame ? 0 : parseFloat(getComputedStyle(element, "::before").left);
    return { left: rect.left + inset, right: rect.right - inset };
  }, frame);
  const file = await bounds(details);
  const scale = await bounds(zoom);
  if (info.project.name !== "phone") {
    const tabs = await bounds(header.locator("caffold-segmented-control"), true);
    const bot = await bounds(header.locator('[popovertarget="info"]'));
    const tasks = await bounds(header.locator('[popovertarget="tasks"]'));
    const automation = await bounds(header.locator('[popovertarget="automation"]'));
    const toolbarGap = automation.left - tabs.right;
    expect.soft(Math.abs(tasks.left - automation.right - toolbarGap)).toBeLessThanOrEqual(1);
    expect.soft(Math.abs(bot.left - tasks.right - toolbarGap)).toBeLessThanOrEqual(1);
    const viewerGap = Math.max(file.left - scale.right, scale.left - file.right);
    expect.soft(Math.abs(toolbarGap - viewerGap), JSON.stringify({ toolbarGap, viewerGap })).toBeLessThanOrEqual(1);
    expect.soft(Math.abs(bot.right - file.right)).toBeLessThanOrEqual(1);
  }
  expect(scale.right).toBeLessThan(file.left);

  await zoom.focus();
  await page.keyboard.press("Tab");
  await expect(details).toBeFocused();
  await zoom.press("Enter");
  const popup = pane.locator("caffold-zoom-control");
  await expect(popup).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press("Escape");
  await expect(zoom).toBeFocused();
});

test("a ticket link in a Bot reply opens its preview and browser Back returns to the draft", { tag: ["@server-changes", "@webkit"] }, async ({ page }, info) => {
  const { root } = location(info);
  const name = "행사/송년회 티켓.pdf";
  await mkdir(root + "/행사", { recursive: true });
  await copyFile(repositoryPath("frontend/tests/e2e/fixtures/review-document.pdf"), root + "/" + name);
  const path = "files/" + name;
  const target = encodeURI(path);

  await page.goto("/bots/" + botId);
  await emitTaskDetailBootstrap(page, {
    ...detail,
    events: [{
      id: "answer", taskId, type: "assistant_message", position: { anchorMs: 1000, index: 0 },
      payload: { phase: "final", text: "[티켓](" + target + ")" },
    }],
    fileLinks: [{ eventId: "answer", linkId: 0, target, status: "resolved", taskRelativePath: path }],
  });
  const prompt = page.locator("caffold-composer:visible textarea[name=prompt]");
  await prompt.fill("Draft");

  const link = page.getByRole("link", { name: "티켓" });
  const url = files + "&" + new URLSearchParams({ file: name });
  await expect(link).toHaveAttribute("href", url);
  await link.click();
  await expect(page).toHaveURL(url);
  await expect(page.locator("caffold-bot-files .pdf-viewer-page canvas").first()).toBeVisible();
  await expect(page.locator('caffold-file-list [data-file-tree-path="행사"]')).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator('caffold-file-list [data-file-tree-path="행사/송년회 티켓.pdf"]')).toBeVisible();

  await page.goBack();
  await expect(prompt).toHaveValue("Draft");
  await expect(link).toBeVisible();
});

test("a new Bot answer links only into its own Files and the viewer goes back to that folder", { tag: "@phone" }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root + "/행사", { recursive: true });
  const name = "행사/티켓 100%.pdf";
  await copyFile(repositoryPath("frontend/tests/e2e/fixtures/review-document.pdf"), root + "/" + name);

  await page.goto("/bots/" + botId);
  await emitTaskDetailBootstrap(page, detail);
  await page.evaluate(({ taskId, name }) => {
    const paths = ["files/" + name, "files-other/a.txt", "../private.txt", "files/../private.txt", ".caffold/uploads/a.txt", "../old/files/" + name];
    const fileLinks = paths.map((taskRelativePath, linkId) => ({
      eventId: "live", linkId, target: encodeURI(taskRelativePath), status: "resolved", taskRelativePath,
    }));
    const text = fileLinks.map(({ linkId, target }) => "[Item " + linkId + "](" + target + ")").join(" ");
    window.__caffoldTaskSse.source(taskId).emit("task-event", {
      taskId, revision: 2, eventRevision: 2,
      event: {
        id: "live", taskId, type: "assistant_message", summary: "Tickets",
        payload: { phase: "final", text }, position: { anchorMs: Date.now(), index: 0 },
      },
      fileLinks,
    });
  }, { taskId, name });

  const message = page.locator("caffold-bot-detail caffold-markdown").filter({ hasText: "Item 4" });
  const link = message.getByRole("link");
  await expect(link).toHaveCount(1);
  await expect(link).toHaveText("Item 0");
  await expect(link).toHaveAttribute("href", files + "&" + new URLSearchParams({ file: name }));

  await link.press("Enter");
  const pane = page.locator("caffold-bot-files");
  await expect(pane.locator(".pdf-viewer-page canvas").first()).toBeVisible();
  await pane.locator(".viewer-close-button").click();
  await expect(page).toHaveURL(files);
  await expect(pane.getByText("티켓 100%.pdf", { exact: true })).toBeInViewport();
});

function watchedFolders(page) {
  return page.evaluate(() => window.__botSources
    .filter(source => source.channel === "watch" && !source.closed)
    .map(source => source.context));
}

async function notifyFolder(page, path, type, paths = []) {
  await expect.poll(() => watchedFolders(page)).toContain(path);
  await page.evaluate(({ path, type, paths }) => {
    const source = window.__botSources.find(candidate =>
      candidate.channel === "watch" && !candidate.closed && candidate.context === path);
    source.emit(type, { scopePath: path, paths, revision: 1 });
  }, { path, type, paths });
}

test("Files shows only the curated directory and keeps the conversation draft", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, info) => {
  const { cwd, root, path } = location(info);
  await mkdir(cwd + "/.caffold/uploads", { recursive: true });
  await writeFile(cwd + "/.caffold/uploads/private.txt", "original");

  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const prompt = page.locator("caffold-composer:visible textarea[name=prompt]");
  await prompt.fill("Draft");
  const header = page.locator("caffold-bot-header");
  await header.getByRole("button", { name: "Files", exact: true }).click();
  const list = page.locator("caffold-bot-files caffold-file-list");
  await expect(list.locator(".entry-count")).toHaveText("0 entries");
  await expect(list.locator(".file-tree-entry")).toHaveCount(0);
  await expect(list.locator(".file-refresh-button")).toHaveCount(0);
  await expect.poll(() => watchedFolders(page)).toContain(path);

  await mkdir(root);
  await notifyFolder(page, path, "change", [path + "/files"]);
  await expect.poll(() => watchedFolders(page)).toEqual([path + "/files"]);

  await mkdir(root + "/Empty");
  await notifyFolder(page, path + "/files", "change", [path + "/files/Empty"]);
  await list.getByText("Empty").click();
  await expect(list.locator(".file-tree-entry")).toHaveCount(1);
  await expect(list.getByText("..")).toHaveCount(0);
  await expect(list.locator('[data-file-tree-path="Empty"]')).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => watchedFolders(page)).toContain(path + "/files/Empty");

  await header.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(prompt).toHaveValue("Draft");
  await expect.poll(() => watchedFolders(page)).not.toContain(path + "/files/Empty");

  await copyFile(cwd + "/.caffold/uploads/private.txt", root + "/Empty/Shared.txt");
  await header.getByRole("button", { name: "Files", exact: true }).click();
  await expect(page).toHaveURL(files);
  await expect(list.getByText("Shared.txt")).toBeVisible();

  await list.getByText("Empty", { exact: true }).click();
  await expect.poll(() => watchedFolders(page)).toEqual([path + "/files"]);
  await expect(page).toHaveURL(files);
  await expect(list.locator(".file-tree-entry")).toHaveCount(1);
  await expect(list.getByText("Empty")).toBeVisible();
});

test("direct links open previews with relative details and only offer supported choices", { tag: ["@server-changes", "@webkit"] }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root + "/Event", { recursive: true });
  await copyFile(repositoryPath("frontend/assets/icons/favicon-32.png"), root + "/photo.png");
  await writeFile(root + "/Event/guide.md", "# Event guide\n\n![Picture](../photo.png)");
  await writeFile(root + "/Event/venue.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  await writeFile(root + "/Event/read.txt", "Just text");
  const requests = [];
  page.on("request", request => {
    if (request.url().includes(taskId)) requests.push(request.url());
  });

  await page.goto(files + "&file=Event%2Fguide.md");
  const pane = page.locator("caffold-bot-files");
  await expect(pane.locator("caffold-markdown-preview")).toContainText("Event guide");
  await expect(pane.getByRole("img", { name: "Picture" })).toHaveJSProperty("naturalWidth", 32);

  await pane.getByRole("button", { name: "Source", exact: true }).click();
  await expect(page).toHaveURL(files + "&file=Event%2Fguide.md&view=source");
  await expect(pane.locator("caffold-code-viewer")).toContainText("# Event guide");
  await page.reload();
  await expect(pane.locator("caffold-code-viewer")).toContainText("# Event guide");

  const infoButton = pane.locator(".file-details-button");
  await infoButton.focus();
  await infoButton.press("Enter");
  const popover = pane.locator(".file-details-popover");
  await popover.locator(".file-details-location").press("Enter");
  await expect(popover.locator(".file-details-path-value")).toHaveText("Event/guide.md");
  expect(await popover.locator("caffold-copy-value").evaluate(el => el.value)).toBe("Event/guide.md");
  await expect(popover).not.toContainText("planner");
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(infoButton).toBeFocused();

  await page.goBack();
  await expect(page).toHaveURL(files);
  await pane.getByText("venue.svg", { exact: true }).click();
  await expect(pane.locator(".image-preview")).toBeVisible();
  await pane.getByRole("button", { name: "Source", exact: true }).click();
  await expect(pane.locator("caffold-code-viewer")).toContainText("<svg");

  await pane.getByText("read.txt", { exact: true }).click();
  await expect(pane.locator("caffold-code-viewer")).toContainText("Just text");
  await expect(pane.locator(".viewer-change-control")).toHaveCount(0);
  await expect(pane.locator('[data-file-tree-path="Event"]')).toHaveAttribute("aria-expanded", "true");
  await expect(pane.getByText("..", { exact: true })).toHaveCount(0);

  await pane.getByText("photo.png", { exact: true }).click();
  const picture = pane.locator("img.image-preview");
  await expect(picture).toHaveJSProperty("naturalWidth", 32);
  const width = (await picture.boundingBox()).width;
  await pane.getByRole("button", { name: "Zoom", exact: true }).click();
  await pane.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(async () => (await picture.boundingBox()).width).toBeGreaterThan(width);
  await page.keyboard.press("Escape");
  await expect(pane.locator(".viewer-change-control")).toHaveCount(0);

  expect(requests).toEqual([]);
});

test("an audio file plays in place with no other representation and keeps its Download", { tag: "@server-steady" }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root + "/Sounds", { recursive: true });
  await writeFile(root + "/Sounds/take.wav", toneWav(1));

  await page.goto(files + "&file=Sounds%2Ftake.wav");
  const pane = page.locator("caffold-bot-files");
  const player = pane.locator("caffold-audio-viewer audio");
  await expect.poll(() => player.evaluate(el => el.duration)).toBeCloseTo(1, 1);
  expect(await player.evaluate(el => el.paused)).toBe(true);
  await expect(pane.locator(".viewer-change-control")).toHaveCount(0);

  await pane.getByRole("button", { name: "Show details for take.wav" }).click();
  await expect(pane.locator(".file-details-popover").getByRole("link", { name: "Download" }))
    .toHaveAttribute("href", /\/api\/download\?path=.*Sounds%2Ftake\.wav$/);
});

test("a video plays in place with no other representation and keeps its Download", { tag: "@server-steady" }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root + "/Clips", { recursive: true });
  await copyFile(repositoryPath("frontend/tests/e2e/fixtures/landscape-video.webm"), root + "/Clips/demo.webm");

  await page.goto(files + "&file=Clips%2Fdemo.webm");
  const pane = page.locator("caffold-bot-files");
  const player = pane.locator("caffold-video-viewer video");
  await expect.poll(() => player.evaluate(el => el.duration)).toBeCloseTo(30, 1);
  expect(await player.evaluate(el => el.paused)).toBe(true);
  await expect(pane.locator(".viewer-change-control")).toHaveCount(0);

  await pane.getByRole("button", { name: "Show details for demo.webm" }).click();
  await expect(pane.locator(".file-details-popover").getByRole("link", { name: "Download" }))
    .toHaveAttribute("href", /\/api\/download\?path=.*Clips%2Fdemo\.webm$/);
});

test("Action Hints open the tab, file, representation, details and original download", { tag: "@server-steady" }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root);
  await writeFile(root + "/guide.md", "# Program");
  const bytes = Buffer.from([0, 159, 146, 150, 0, 1, 2, 3]);
  await writeFile(root + "/data.bin", bytes);

  await page.goto(`/bots/${botId}`);
  await activateActionHint(page, "Open Files");
  await activateActionHint(page, /guide\.md file$/);
  const pane = page.locator("caffold-bot-files");
  await expect(pane.locator("caffold-markdown-preview")).toContainText("Program");
  await activateActionHint(page, "Show Source");
  await expect(pane.locator("caffold-code-viewer")).toContainText("# Program");

  await activateActionHint(page, /data\.bin file$/);
  await expect(pane.locator(".notice-panel")).toContainText("This file cannot be previewed.");
  await expect(pane.getByRole("link", { name: "Download" }))
    .toHaveAttribute("href", /\/api\/download\?path=.*data\.bin$/);
  await activateActionHintIntoPopover(page, "Show details for data.bin");
  const code = await popoverActionHintDialog(page)
    .getByRole("button", { name: / — Download$/ })
    .getAttribute("data-action-hint-code");
  expect(code).toMatch(/^[A-Z]+$/);

  const download = page.waitForEvent("download");
  await page.keyboard.type(code.toLowerCase());
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("data.bin");
  expect(await readFile(await saved.path())).toEqual(bytes);
});

test("a failed branch retries in place without exposing a host path or replacing its siblings", { tag: "@server-changes" }, async ({ page }, info) => {
  const { root, path } = location(info);
  await mkdir(root + "/Tickets", { recursive: true });
  await writeFile(root + "/Tickets/seat.txt", "Front");
  await writeFile(root + "/other.txt", "Other");
  const folder = path + "/files/Tickets";
  await page.route(url => url.pathname === "/api/list" && url.searchParams.get("path") === folder, route =>
    route.fulfill({ status: 403, json: { error: { code: "forbidden", message: "/private/host" } } }), { times: 1 });

  await page.goto(files);
  const list = page.locator("caffold-bot-files caffold-file-list");
  const tickets = list.locator('[data-file-tree-path="Tickets"]');
  await tickets.click();
  await expect(list.locator(".file-tree-status")).toContainText("Cannot open this folder.");
  await expect(list).not.toContainText("/private/host");
  await expect(list.getByText("other.txt")).toBeVisible();

  await tickets.click();
  await tickets.click();
  await expect(list.getByText("seat.txt")).toBeVisible();
  await expect(page).toHaveURL(files);
});

test("folders unfold beside a selected file and only visible branches keep their watches", { tag: "@server-changes" }, async ({ page }, info) => {
  const { root, path } = location(info);
  const folder = path + "/files";
  await mkdir(root + "/Tickets/December", { recursive: true });
  await mkdir(root + "/Notes");
  await writeFile(root + "/plan.txt", "Travel plan");
  await writeFile(root + "/Tickets/December/seat.txt", "Front");

  await page.goto(files + "&file=plan.txt");
  const pane = page.locator("caffold-bot-files");
  const list = pane.locator("caffold-file-list");
  const active = pane.locator("caffold-code-viewer");
  await expect(active).toContainText("Travel plan");
  const length = await page.evaluate(() => history.length);

  await activateActionHint(page, "Expand Tickets");
  await list.getByText("December").click();
  await list.getByText("Notes", { exact: true }).click();
  await expect(list.getByText("seat.txt")).toBeVisible();
  await expect(page).toHaveURL(files + "&file=plan.txt");
  expect(await page.evaluate(() => history.length)).toBe(length);
  await expect.poll(() => watchedFolders(page)).toHaveLength(4);

  await writeFile(root + "/Notes/extra.md", "New");
  await notifyFolder(page, folder + "/Notes", "change", [folder + "/Notes/extra.md"]);
  await expect(list.getByText("extra.md")).toBeVisible();

  await list.getByText("Tickets", { exact: true }).click();
  await expect.poll(() => watchedFolders(page)).toEqual([folder, folder + "/Notes"]);
  await expect(list.getByText("seat.txt")).toHaveCount(0);

  await writeFile(root + "/Tickets/December/extra.txt", "New file");
  await list.getByText("Tickets", { exact: true }).click();
  await notifyFolder(page, folder + "/Tickets/December", "ready");
  await expect(list.getByText("extra.txt")).toBeVisible();

  await rm(root + "/Tickets", { recursive: true });
  await notifyFolder(page, folder, "change", [folder + "/Tickets"]);
  await expect(list.getByText("Tickets", { exact: true })).toHaveCount(0);
  await expect.poll(() => watchedFolders(page)).toEqual([folder, folder + "/Notes"]);
  await expect(active).toContainText("Travel plan");
});

test("removing a branch cancels a slow read before a replacement can use its path", { tag: "@server-changes" }, async ({ page }, info) => {
  const { root, path } = location(info);
  const folder = path + "/files";
  await mkdir(root + "/Show", { recursive: true });
  const branch = url => url.pathname === "/api/list" && url.searchParams.get("path") === folder + "/Show";
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  await page.route(branch, async route => {
    started.resolve();
    await release.promise;
    await route.fulfill({ json: { path: folder + "/Show", entries: [{ name: "old.txt", kind: "file", supported: true }] } });
    finished.resolve();
  }, { times: 1 });

  await page.goto(files);
  const list = page.locator("caffold-bot-files caffold-file-list");
  const row = list.locator('[data-file-tree-path="Show"]');
  await row.click();
  await started.promise;

  const cancelled = page.waitForEvent("requestfailed", request => branch(new URL(request.url())));
  await rm(root + "/Show", { recursive: true });
  await notifyFolder(page, folder, "change", [folder + "/Show"]);
  await expect(row).toHaveCount(0);

  await mkdir(root + "/Show");
  await writeFile(root + "/Show/new.txt", "Replacement");
  await notifyFolder(page, folder, "change", [folder + "/Show"]);
  await row.click();
  await expect(list.getByText("new.txt")).toBeVisible();

  release.resolve();
  await finished.promise;
  await cancelled;
  await expect(list.getByText("old.txt")).toHaveCount(0);
  await expect(list.getByText("new.txt")).toBeVisible();
});

test("a missing root follows creation, removal and recreation without listing the Bot workspace", { tag: "@server-changes" }, async ({ page }, info) => {
  const { root, path } = location(info);
  const folder = path + "/files";
  const outside = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === "/api/list" && url.searchParams.get("path") !== folder) outside.push(url.search);
  });

  await page.goto(files);
  const pane = page.locator("caffold-bot-files");
  await expect.poll(() => watchedFolders(page)).toEqual([path]);

  await mkdir(root);
  await writeFile(root + "/first.txt", "First");
  // The first file landed between the initial read and Watch registration.
  await notifyFolder(page, path, "ready");
  await expect(pane.getByText("first.txt")).toBeVisible();
  await expect.poll(() => watchedFolders(page)).toEqual([folder]);

  await rm(root, { recursive: true });
  await notifyFolder(page, folder, "change", [folder]);
  await expect(pane.locator(".entry-count")).toHaveText("0 entries");
  await expect.poll(() => watchedFolders(page)).toEqual([path]);

  await mkdir(root);
  await writeFile(root + "/next.txt", "Next");
  await notifyFolder(page, path, "change", [folder]);
  await expect(pane.getByText("next.txt")).toBeVisible();

  expect(outside).toEqual([]);
});

test("manual refresh is available only during a Watch interruption", { tag: ["@server-changes", "@webkit"] }, async ({ page }, info) => {
  const { root, path } = location(info);
  const folder = path + "/files";
  await mkdir(root);

  await page.goto(files);
  const pane = page.locator("caffold-bot-files");
  const refresh = pane.locator(".file-refresh-button");
  await expect(pane.locator(".entry-count")).toHaveText("0 entries");
  await expect(refresh).toHaveCount(0);

  await notifyFolder(page, folder, "watch-error");
  await expect(refresh).toBeVisible();
  await writeFile(root + "/first.txt", "First");
  await refresh.focus();
  await refresh.press("Enter");
  await expect(pane.getByText("first.txt")).toBeVisible();
  await expect(refresh).toBeFocused();

  await writeFile(root + "/second.txt", "Second");
  await notifyFolder(page, folder, "ready");
  await expect(pane.getByText("second.txt")).toBeVisible();
  await expect(refresh).toHaveCount(0);
  await expect(pane.locator("caffold-file-list")).toBeFocused();
});

test("a sibling change leaves the open file alone and a selected change rereads it", { tag: "@server-changes" }, async ({ page }, info) => {
  const { root, path } = location(info);
  const folder = path + "/files";
  await mkdir(root);
  await writeFile(root + "/open.txt", "Before");

  await page.goto(files + "&file=open.txt");
  const pane = page.locator("caffold-bot-files");
  const viewer = pane.locator("caffold-code-viewer");
  await expect(viewer).toContainText("Before");
  await pane.locator(".file-details-button").click();
  const reads = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/file") reads.push(request.url());
  });

  await writeFile(root + "/other.txt", "Other");
  await notifyFolder(page, folder, "change", [folder + "/other.txt"]);
  await expect(pane.getByText("other.txt")).toBeVisible();
  expect(reads).toEqual([]);
  await expect(pane.locator(".file-details-popover")).toBeVisible();

  await writeFile(root + "/open.txt", "After");
  await notifyFolder(page, folder, "change", [folder + "/open.txt"]);
  await expect(viewer).toContainText("After");
  await expect(pane.locator(".file-details-popover")).toBeVisible();
});

test("an old bot's pending file read cannot populate the next bot", { tag: "@server-changes" }, async ({ page }, info) => {
  const { root, path } = location(info);
  await mkdir(root);
  await writeFile(root + "/a.txt", "First bot");
  await mkdir(root + "/Another");
  await writeFile(root + "/Another/a.txt", "Second bot");
  await page.route("**/api/workspaces/other-office/files-root", route =>
    route.fulfill({ json: { path: path + "/files/Another" } }));
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  await page.route("**/api/file?*", async route => {
    if (new URL(route.request().url()).searchParams.get("path") !== path + "/files/a.txt") return route.fallback();
    started.resolve();
    await release.promise;
    await route.fulfill({ json: { path: path + "/files/a.txt", name: "a.txt", content: "First bot" } });
    finished.resolve();
  });

  await page.goto(files + "&file=a.txt");
  await started.promise;

  const cancelled = page.waitForEvent("requestfailed", request =>
    new URL(request.url()).searchParams.get("path") === path + "/files/a.txt");
  const header = page.locator("caffold-bot-header");
  await header.getByRole("button", { name: "Conversation", exact: true }).click();
  await page.locator("caffold-bot-navigator").getByText("Another bot").click();
  await header.getByRole("button", { name: "Files", exact: true }).click();
  const pane = page.locator("caffold-bot-files");
  await pane.getByText("a.txt", { exact: true }).click();
  await expect(pane.locator("caffold-code-viewer")).toContainText("Second bot");

  release.resolve();
  await finished.promise;
  await cancelled;
  await expect(pane.locator("caffold-code-viewer")).toContainText("Second bot");
});

test("the title and file controls share narrow and wide headers in both directions", { tag: "@all-viewports" }, async ({ page }, info) => {
  const { root } = location(info);
  const name = "important-".repeat(16) + "guide.md";
  await mkdir(root);
  await writeFile(root + "/" + name, "# Information");
  await page.route(/\/api\/workspaces(?:\?|$)/, (route) =>
    route.fulfill({ json: [office({ ...task, title: "🎫 " + "تذاكر الفعاليات ".repeat(18) })] }),
  );
  const widths = { desktop: [1061, 1280], foldable: [561, 1060], phone: [320, 520, 521, 560] };

  await page.goto(files);
  const header = page.locator("caffold-bot-header");
  const pane = page.locator("caffold-bot-files");
  await expect(pane.getByText(name)).toBeVisible();
  await setPageDisplayLocale(page, "ar");
  await expect(header.locator('[data-segmented-value="files"]')).toHaveAccessibleName("الملفات");
  for (const width of widths[info.project.name]) {
    await page.setViewportSize({ width, height: 810 });
    await expect(header.locator('[popovertarget="info"]')).toBeInViewport({ ratio: 0.95 });
    const title = header.getByRole("heading").locator("bdi");
    expect(await title.evaluate(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(pane.locator(".entry-count")).toBeInViewport({ ratio: 0.95 });
    await expect(header.locator("caffold-segmented-control")).toBeInViewport({ ratio: 0.95 });
  }
  await captureReviewScreenshot(page, info, "files-rtl");

  await setPageDisplayLocale(page, "ko");
  await expect(header.locator('[data-segmented-value="conversation"]')).toHaveAccessibleName("대화");
  await pane.getByText(name).click();
  await expect(pane.locator("caffold-markdown-preview")).toContainText("Information");
  await expect(pane.locator(".file-details-button")).toBeInViewport({ ratio: 0.95 });
  await expect(pane.getByRole("button", { name: "원본" })).toBeInViewport({ ratio: 0.95 });
});

test("a missing workspace keeps Back to the bot list on a phone", { tag: "@phone" }, async ({ page }) => {
  for (const address of ["files?file=ticket.pdf", "board"]) {
    await page.goto(`/workspaces/missing/${address}`);
    await expect(page.getByRole("heading", { name: "Workspace not found" })).toBeVisible();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL("/bots");
  }
});

test("a deleted file leaves focus in its empty folder on Back", { tag: ["@server-changes", "@webkit"] }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root);
  await writeFile(root + "/gone.txt", "Ticket");

  await page.goto(files);
  const pane = page.locator("caffold-bot-files");
  const row = pane.locator(".file-tree-entry");
  await expect(row).toHaveAttribute("data-file-tree-path", "gone.txt");

  await rm(root + "/gone.txt");
  await row.click();
  await expect(pane.locator(".error-panel")).toContainText("This file could not be found.");

  const folder = location(info).path + "/files";
  await notifyFolder(page, folder, "change", [folder + "/gone.txt"]);
  await expect(row).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(files);
  await expect(pane.locator("caffold-file-list")).toBeFocused();
  await expect(pane.locator(".entry-count")).toHaveText("0 entries");
});

test("a reply received in Files stays unseen until Conversation opens", { tag: "@server-changes" }, async ({ page }) => {
  const marks = [];
  await page.route(`**/api/tasks/${taskId}/seen`, (route) => {
    marks.push(route.request().method());
    return route.fulfill({ json: task });
  });

  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, detail);
  const header = page.locator("caffold-bot-header");
  await header.getByRole("button", { name: "Files", exact: true }).click();
  await expect(page.locator("caffold-bot-files")).toBeVisible();

  await page.evaluate((state) => {
    window.__caffoldTaskSse.source(state.taskId).emit("task-state", state);
  }, { taskId, task: { ...task, title: "Tickets ready", unseen: true }, revision: 2 });
  await expect(header.getByRole("heading")).toHaveText("Tickets ready");
  expect(marks).toEqual([]);

  await header.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect.poll(() => marks).toEqual(["PUT"]);
});

// The Bot's conversation in the round button and card over Files. The card's
// content is the host's light DOM; its frame is in the host's shadow root.
function floatingConversation(page) {
  const floating = page.locator("caffold-bot-detail caffold-floating-conversation");
  return {
    floating,
    open: floating.getByRole("button", { name: /^Show the conversation/ }),
    card: floating.locator(".floating-conversation-card"),
    header: floating.locator(".floating-conversation-header"),
    draft: floating.locator('textarea[name="prompt"]'),
  };
}

const earlierAnswer = {
  id: "answer", taskId, type: "assistant_message", position: { anchorMs: 1000, index: 0 },
  payload: { phase: "final", text: "Your ticket is in Files." },
};

function overlaps(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test("the conversation opens over the tree and a PDF and folds back to the same row and page", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root + "/Tickets", { recursive: true });
  await Promise.all(Array.from({ length: 64 }, (_, index) =>
    writeFile(root + "/Tickets/" + index + ".txt", "event")));
  await copyFile(repositoryPath("frontend/tests/e2e/fixtures/review-document.pdf"), root + "/Tickets/Friday.pdf");
  const phone = info.project.name === "phone" || info.project.name === "webkit";
  if (info.project.name === "webkit") await page.setViewportSize({ width: 390, height: 844 });

  await page.goto(`/bots/${botId}`);
  await emitTaskDetailBootstrap(page, { ...detail, events: [earlierAnswer] });
  await page.locator("caffold-composer:visible textarea[name=prompt]").fill("Which seat is mine?");
  const header = page.locator("caffold-bot-header");
  await header.getByRole("button", { name: "Files", exact: true }).click();
  const pane = page.locator("caffold-bot-files");
  const list = pane.locator("caffold-file-list");
  await list.getByText("Tickets", { exact: true }).click();
  const ticket = list.locator('[data-file-tree-path="Tickets/Friday.pdf"]');
  await ticket.scrollIntoViewIfNeeded();
  const scroller = list.locator(".file-tree-scroll");
  const offset = await scroller.evaluate(el => el.scrollTop);
  expect(offset).toBeGreaterThan(0);
  const { open, card, header: fold, draft } = floatingConversation(page);

  await open.click();
  await expect(card).toBeVisible();
  await expect(draft).toHaveValue("Which seat is mine?");
  await fold.click();
  await expect(card).toBeHidden();
  await expect(open).toBeFocused();
  await expect(page).toHaveURL(files);
  expect(await scroller.evaluate(el => el.scrollTop)).toBe(offset);
  await expect(ticket).toBeInViewport();
  await expect(list.locator('[data-file-tree-path="Tickets"]')).toHaveAttribute("aria-expanded", "true");

  await ticket.click();
  const pdf = pane.locator("caffold-pdf-viewer");
  await expect(pdf).toHaveAttribute("data-render-state", "pdf");
  const reading = await pdf.evaluate(el => {
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
    return el.scrollTop;
  });
  expect(reading).toBeGreaterThan(0);

  await open.click();
  await expect(card).toBeVisible();
  await expect(draft).toHaveValue("Which seat is mine?");
  await captureReviewScreenshot(page, info, "files-conversation");
  await fold.click();
  await expect(card).toBeHidden();
  await expect(page).toHaveURL(files + "&file=Tickets%2FFriday.pdf");
  expect(await pdf.evaluate(el => el.scrollTop)).toBe(reading);
  await expect(ticket).toHaveAttribute("aria-current", "true");

  // A phone shows the open file under its own header alone; the button covers
  // neither its Back nor its tools.
  if (!phone) return;
  await expect(header).toBeHidden();
  const button = await open.boundingBox();
  for (const control of [".viewer-close-button", ".viewer-zoom-button", ".file-details-button"]) {
    const box = await pane.locator(control).boundingBox();
    expect(overlaps(button, box), control).toBe(false);
  }
});

test("a direct visit reads the conversation once its card first opens and talks to the Bot there", { tag: "@server-changes" }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root);
  await writeFile(root + "/plan.txt", "Travel plan");
  await page.route(/\/api\/workspaces(?:\?|$)/, (route) =>
    route.fulfill({ json: [office({ ...task, unseen: true })] }),
  );
  const marks = [];
  await page.route(`**/api/tasks/${taskId}/seen`, (route) => {
    marks.push(route.request().method());
    return route.fulfill({ json: task });
  });
  const prompts = [];
  await page.route(`**/api/tasks/${taskId}/prompts`, (route) => {
    prompts.push(route.request().postDataJSON());
    return route.fulfill({ json: { taskId, turnId: "seat", userMessageId: "question", steered: false } });
  });
  const subscriptions = () => page.evaluate(id => window.__botSources.filter(source =>
    source.channel === "task-detail" && source.context === id).length, taskId);

  await page.goto(files + "&file=plan.txt");
  const viewer = page.locator("caffold-bot-files caffold-code-viewer");
  await expect(viewer).toContainText("Travel plan");
  const { floating, open, card, header, draft } = floatingConversation(page);
  await expect(open).toHaveAccessibleName("Show the conversation — completed, not viewed");
  expect(await subscriptions()).toBe(0);
  expect(marks).toEqual([]);

  await open.click();
  await expect(floating.getByText("Loading conversation…")).toBeVisible();
  await expect.poll(subscriptions).toBe(1);
  await emitTaskDetailBootstrap(page, { ...detail, task: { ...task, unseen: true }, events: [earlierAnswer] });
  await expect(floating.getByText("Your ticket is in Files.")).toBeVisible();
  await expect.poll(() => marks).toEqual(["PUT"]);

  await draft.fill("Which seat is mine?");
  await draft.press("Enter");
  await expect.poll(() => prompts.length).toBe(1);
  expect(prompts[0].prompt).toBe("Which seat is mine?");

  await page.evaluate((id) => {
    const source = window.__caffoldTaskSse.source(id);
    const event = (eventId, type, index, payload) => ({
      taskId: id, revision: 2 + index, eventRevision: 2 + index,
      event: { id: eventId, taskId: id, type, summary: type, position: { anchorMs: 2000, index }, payload },
    });
    source.emit("task-event", event("question", "user_message", 0,
      { turnId: "seat", itemId: "question", text: "Which seat is mine?" }));
    source.emit("task-event", event("reply", "assistant_message", 1,
      { turnId: "seat", phase: "final", text: "Seat 12A, row 12." }));
  }, taskId);
  await expect(floating.getByText("Seat 12A, row 12.")).toBeVisible();
  await expect(draft).toHaveValue("");

  await header.click();
  await expect(card).toBeHidden();
  await open.click();
  await expect(floating.getByText("Seat 12A, row 12.")).toBeVisible();
  expect(await subscriptions()).toBe(1);
  expect(prompts).toHaveLength(1);
  await expect(viewer).toContainText("Travel plan");
  await expect(page).toHaveURL(files + "&file=plan.txt");
});

test("the keyboard opens the conversation over a file and Escape folds it back to its button", { tag: "@server-changes" }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root);
  await writeFile(root + "/plan.txt", "Travel plan");

  await page.goto(files + "&file=plan.txt");
  await expect(page.locator("caffold-bot-files caffold-code-viewer")).toContainText("Travel plan");
  const { open, card, header, draft } = floatingConversation(page);

  await activateActionHint(page, "Show the conversation");
  await expect(card).toBeVisible();
  await expect(header).toBeFocused();
  await emitTaskDetailBootstrap(page, detail);
  await expect(draft).toBeVisible();

  // The file keeps its hints beside the card's.
  const dialog = await enterActionHints(page);
  await expect(dialog.getByRole("button", { name: / — Fold the conversation$/ })).toBeVisible();
  await expect(dialog.getByRole("button", { name: / — Show details for plan\.txt$/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await draft.focus();
  await page.keyboard.press("Escape");
  await expect(header).toBeFocused();
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(open).toBeFocused();
  await expect(page).toHaveURL(files + "&file=plan.txt");
});

// The elements under a point, through every open shadow root.
function hitTags(page, x, y) {
  return page.evaluate(([pointX, pointY]) => {
    const tags = [];
    let element = document.elementFromPoint(pointX, pointY);
    while (element) {
      tags.push(element.tagName);
      const inner = element.shadowRoot?.elementFromPoint(pointX, pointY);
      element = inner && inner !== element ? inner : null;
    }
    return tags;
  }, [x, y]);
}

test("the open conversation lies over the Files list drawer and its shade", { tag: "@foldable" }, async ({ page }, info) => {
  // Wide enough to reach over the drawer, short of the strip that opens it.
  await page.addInitScript(() => {
    localStorage.setItem("caffold:floating-conversation-size", JSON.stringify({ width: 700, height: 4000 }));
  });
  const { root } = location(info);
  await mkdir(root);
  await writeFile(root + "/plan.txt", "Travel plan");

  await page.goto(files + "&file=plan.txt");
  const pane = page.locator("caffold-bot-files");
  await expect(pane.locator("caffold-code-viewer")).toContainText("Travel plan");
  const { open, card } = floatingConversation(page);
  await open.click();
  await expect(card).toBeVisible();

  await pane.locator(".split-view-strip").click();
  const drawer = pane.locator(".split-view-list");
  await expect(pane.locator("caffold-file-list")).toBeInViewport();
  await drawer.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)));

  const [drawerBox, cardBox] = await Promise.all([drawer.boundingBox(), card.boundingBox()]);
  const onTop = async (x, y) => {
    const tags = await hitTags(page, x, y);
    return tags[tags.indexOf("CAFFOLD-BOT-DETAIL") + 1];
  };
  expect(drawerBox.x + drawerBox.width - cardBox.x).toBeGreaterThan(20);
  expect(await onTop((cardBox.x + drawerBox.x + drawerBox.width) / 2, cardBox.y + cardBox.height / 2))
    .toBe("CAFFOLD-FLOATING-CONVERSATION");
  // The shade over the file stops at the card too.
  expect(await onTop(cardBox.x + cardBox.width - 40, cardBox.y + cardBox.height - 40))
    .toBe("CAFFOLD-FLOATING-CONVERSATION");
});

test("a phone's conversation sheet folds when a link in it or Back changes the file or leaves Files", { tag: "@phone" }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root);
  await writeFile(root + "/ticket.txt", "Friday ticket");

  await page.goto(`/workspaces/${workspaceId}/board?bot=${botId}`);
  await page.locator("caffold-bot-header").getByRole("button", { name: "Files", exact: true }).click();
  await expect(page).toHaveURL(files);
  const { floating, open, card } = floatingConversation(page);
  await open.click();
  const target = "files/ticket.txt";
  await emitTaskDetailBootstrap(page, {
    ...detail,
    events: [{ ...earlierAnswer, payload: { phase: "final", text: "[Your ticket](" + target + ")" } }],
    fileLinks: [{ eventId: "answer", linkId: 0, target, status: "resolved", taskRelativePath: target }],
  });
  await expect(card).toBeVisible();

  await floating.getByRole("link", { name: "Your ticket" }).click();
  await expect(page).toHaveURL(files + "&file=ticket.txt");
  await expect(card).toBeHidden();
  await expect(page.locator("caffold-bot-files caffold-code-viewer")).toContainText("Friday ticket");

  await open.click();
  await expect(card).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(files);
  await expect(card).toBeHidden();

  await open.click();
  await expect(card).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(`/workspaces/${workspaceId}/board?bot=${botId}`);
  await expect(card).toBeHidden();
});

test("the end of a long file and of a phone's list come up above the conversation button", { tag: ["@desktop", "@phone"] }, async ({ page }, info) => {
  const { root } = location(info);
  await mkdir(root);
  await Promise.all(Array.from({ length: 40 }, (_, index) =>
    writeFile(root + "/ticket-" + String(index).padStart(2, "0") + ".txt", "event")));
  await writeFile(root + "/long.txt", Array.from({ length: 200 }, (_, index) => "line " + (index + 1)).join("\n"));

  const pane = page.locator("caffold-bot-files");
  const { open, card } = floatingConversation(page);
  // Scrolls the nearest scrollport around an element to its end.
  const scrollToEnd = locator => locator.evaluate(element => {
    let node = element;
    while (node && !(node.scrollHeight > node.clientHeight && getComputedStyle(node).overflowY !== "visible"))
      node = node.parentElement ?? node.getRootNode().host;
    node.scrollTop = node.scrollHeight;
  });

  if (info.project.name === "phone") {
    await page.goto(files);
    const rows = pane.locator("caffold-file-list .file-tree-entry");
    await expect(rows.last()).toHaveAttribute("data-file-tree-path", "ticket-39.txt");
    await scrollToEnd(rows.last());
    const [last, button] = await Promise.all([rows.last().boundingBox(), open.boundingBox()]);
    expect(last.y + last.height).toBeLessThanOrEqual(button.y);
    return;
  }

  await page.goto(files + "&file=long.txt");
  const lastLine = pane.locator('caffold-code-viewer .code-row[data-line-number="200"]');
  await expect(lastLine).toBeAttached();
  await scrollToEnd(lastLine);
  const [line, button] = await Promise.all([lastLine.boundingBox(), open.boundingBox()]);
  expect(line.y + line.height).toBeLessThanOrEqual(button.y);

  // Opening the card leaves the file where it was.
  await open.click();
  await expect(card).toBeVisible();
  expect(await lastLine.boundingBox()).toEqual(line);
});

test("an unavailable workspace directory retries without showing the host path", { tag: "@server-changes" }, async ({ page }) => {
  await page.route(`**/api/workspaces/${workspaceId}/files-root`, route => route.fulfill({
    status: 409,
    json: { error: { code: "bot_directory_unavailable", message: "Cannot read /private/host" } },
  }), { times: 1 });

  await page.goto(files);
  const pane = page.locator("caffold-bot-files");
  await expect(pane.locator(".error-panel")).toContainText("Cannot open this folder.");
  await expect(pane).not.toContainText("/private/host");
  await expect(pane.getByRole("button", { name: "Parent directory" })).toHaveCount(0);

  await pane.getByRole("button", { name: "Retry" }).click();
  await expect(pane.locator(".entry-count")).toHaveText("0 entries");
});

test("returning to the foreground rechecks the bot folder and the selected file", { tag: "@server-changes" }, async ({ page }, info) => {
  await page.addInitScript(() => {
    window.__caffoldVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__caffoldVisibilityState,
    });
  });
  const { root } = location(info);
  await mkdir(root);
  await writeFile(root + "/plan.txt", "Before");

  await page.goto(files + "&file=plan.txt");
  const pane = page.locator("caffold-bot-files");
  const viewer = pane.locator("caffold-code-viewer");
  await expect(viewer).toContainText("Before");
  await expect(pane.locator(".entry-count")).toHaveText("1 entry");

  await page.evaluate(() => {
    window.__caffoldVisibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(viewer).toBeHidden();
  await writeFile(root + "/plan.txt", "After");
  await writeFile(root + "/added.txt", "New item");

  await page.evaluate(() => {
    window.__caffoldVisibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(viewer).toContainText("After");
  await expect(pane.locator(".entry-count")).toHaveText("2 entries");
  await expect(pane.getByText("added.txt", { exact: true })).toBeVisible();
});
