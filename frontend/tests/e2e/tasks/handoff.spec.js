import { expect, test } from "@playwright/test";
import { activateActionHint, popoverActionHintDialog } from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { taskDetailFixture } from "../support/task-api-fixture.js";
import {
  AGENT_MODELS_FIXTURE, activeTaskProjection, canonicalTaskState, captureReviewScreenshot,
  createdTaskResponse, emitTaskDetailBootstrap, installEventSourceMock, mockAgentModels,
} from "../support/task-fixtures.js";
import { AGENTS, AGENT_MODELS_ROUTE, fulfillAgentModels } from "../support/agent-catalog-fixture.js";
import { formDialog, formDialogWindow } from "../support/form-dialog.js";

test.beforeEach(async ({ page }) => { await installBrowserDefaults(page); });

for (const managed of [true, false]) {
  test(`continues a ${managed ? "managed worktree" : "directory"} in the selected agent and submits only to the target`, { tag: "@all-viewports" }, async ({ page }, info) => {
    await installEventSourceMock(page, { autoOpen: true });
    await mockAgentModels(page);
    await page.route(AGENT_MODELS_ROUTE, (route) =>
      fulfillAgentModels(route, {
        json: {
          models: [
            AGENT_MODELS_FIXTURE.models[0],
            ...["claude", "grok", "antigravity", "copilot"].map((provider) => ({
              provider,
              model: `${provider}-model`,
              displayName: `${provider} model`,
              isDefault: true,
              efforts: [],
              speeds: [],
            })),
          ],
          unavailable: [],
        },
      }),
    );

    const task = (id, title) => ({
      id, taskId: id, title, preview: title, ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
      cwd: `src/${"long-directory-name/".repeat(8)}project`,
      cwdPath: `src/${"long-directory-name/".repeat(8)}project`, relativeCwd: "", conversationAvailable: true,
      worktree: null, createdMs: 100, updatedMs: 100, recencyMs: 100,
    });
    const source = task("handoff-source", "Review the remaining implementation");
    const target = task("handoff-target", "Continue the implementation");

    const detail = (task, access, provider = "claude") => ({
      provider, taskId: task.taskId, task, workspaceAccess: access,
      syncState: "ready", revision: 1, eventRevision: 1,
      events: [], eventsPage: { nextCursor: null }, eventsRange: { from: null, to: null },
      pendingApprovals: [], historyLoading: false,
    });
    const writable = { mode: "readWrite", ...(managed ? { ownerTaskId: source.id } : {}) };
    const sourceDetail = detail(source, writable);
    const targetDetail = detail(target, { mode: "readWrite", ...(managed ? { ownerTaskId: target.id } : {}) }, "codex");

    const prompt = "Read the source history with read_task_history. Summarize the situation, then wait for the user's next request. Do not modify files or run tests.";
    let created = false;
    const creations = [];
    const submissions = [];
    await page.route(/\/api\/tasks(?:\?|$)/, route => route.fulfill({ json: activeTaskProjection(created ? [target, source] : [source]) }));
    await page.route(/\/api\/tasks\/handoff-source(?:\?|$)/, route => route.fulfill({ json: sourceDetail }));
    await page.route(/\/api\/tasks\/handoff-target(?:\?|$)/, route => route.fulfill({ json: targetDetail }));
    await page.route("**/api/tasks/handoff-source/handoff", async route => {
      creations.push(route.request().postDataJSON());
      created = true;
      if (managed) sourceDetail.workspaceAccess = { mode: "readOnly", reason: "managedByAnotherTask", ownerTaskId: target.id };
      await route.fulfill({ json: { ...createdTaskResponse(targetDetail), prompt } });
    });
    await page.route(/\/api\/tasks\/[^/]+\/prompts/, async route => {
      submissions.push({ url: route.request().url(), body: route.request().postDataJSON() });
      await route.fulfill({ json: { taskId: target.id, turnId: "preparation", userItemId: "handoff-prompt", steered: false } });
    });

    await page.goto(`/tasks/${source.id}`);
    await emitTaskDetailBootstrap(page, sourceDetail);
    await expect(page.getByRole("textbox", { name: "Follow-up prompt" })).toBeEnabled();
    const details = page.getByRole("button", { name: /Task details/ });
    await details.click();
    await expect(page.locator('[data-task-info-action="handoff"]')).toHaveCount(0);
    await page.keyboard.press("Escape");

    const composer = page.locator(".task-follow-up-form");
    const draft = composer.getByRole("textbox", { name: "Follow-up prompt" });
    await draft.fill("Keep this draft until I send it");
    const modelButton = composer.getByRole("button", { name: /^Choose model/ });
    const permission = composer.getByRole("button", { name: "Choose approval mode" });
    await expect(permission).toHaveAttribute("title", "Approve for me");
    const permissionLabel = await permission.getAttribute("title");
    const modelLabel = await modelButton.innerText();
    await modelButton.click();
    const menu = composer.locator(".task-model-popover");
    await expect(menu.locator(".task-provider-option")).toHaveText([
      "Codex",
      "Claude",
      "Grok",
      "Antigravity",
      "GitHub Copilot",
    ]);

    await menu.getByRole("button", { name: "Antigravity", exact: true }).click();
    await expect(menu.getByRole("button", { name: "Continue with Antigravity", exact: true })).toBeVisible();
    await expect(menu.locator('[data-turn-options-action="select-model"]')).toHaveCount(0);
    expect(await menu.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    if (managed) await captureReviewScreenshot(page, info, "handoff-model-picker");

    await menu.getByRole("button", { name: "Codex", exact: true }).click();
    const continueButton = menu.getByRole("button", { name: "Continue with Codex", exact: true });
    await expect(continueButton.locator("svg")).toBeVisible();
    await expect(modelButton).toHaveText(modelLabel);
    await expect(permission).toHaveAttribute("title", permissionLabel);
    await expect(draft).toHaveValue("Keep this draft until I send it");

    await continueButton.scrollIntoViewIfNeeded();
    await continueButton.focus();
    await page.keyboard.press("f");
    const hint = popoverActionHintDialog(page).getByRole("button", { name: / — Continue with Codex$/ });
    await expect(hint).toBeVisible();
    await expect.poll(async () => {
      const control = await continueButton.boundingBox();
      const badge = await hint.boundingBox();
      return Math.abs(control.x + control.width - badge.x - badge.width);
    }).toBeLessThanOrEqual(1);
    const icon = await continueButton.locator("svg").boundingBox();
    const badge = await hint.boundingBox();
    expect(badge.x).toBeGreaterThan(icon.x + icon.width);
    if (managed) await captureReviewScreenshot(page, info, "handoff-action-hint");

    const code = await hint.getAttribute("data-action-hint-code");
    await page.keyboard.type(code.toLowerCase());
    const dialog = formDialog(page, { name: "Continue with another agent", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Only the selected model runs the preparation turn");
    await expect(dialog).toContainText(managed ? "This worktree moves to the new Task" : "The previous Task remains usable");
    const start = dialog.getByRole("button", { name: "Continue with selected agent", exact: true });
    await expect(start).toBeEnabled();
    await expect(dialog.locator(".task-model-button")).toContainText("5.6 Sol");

    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    await expect(start).toHaveCSS("outline-style", "none");
    await start.focus();
    await expect(start).toHaveCSS("outline-style", "solid");
    const restingBorder = await start.evaluate(element => getComputedStyle(element).borderTopColor);
    await cancel.focus();
    await expect(cancel).toHaveCSS("outline-style", "solid");
    if (!info.project.use.hasTouch) {
      await start.hover();
      await expect(start).not.toHaveCSS("border-top-color", restingBorder);
      await page.mouse.move(0, 0);
    }
    expect(await formDialogWindow(dialog).evaluate(element => getComputedStyle(element).boxShadow)).not.toBe("none");

    const geometry = await formDialogWindow(dialog).evaluate(element => {
      const rect = element.getBoundingClientRect();
      const path = element.getRootNode().host.querySelector(".path");
      const footer = element.querySelector("footer").getBoundingClientRect();
      return {
        x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom,
        viewportWidth: innerWidth, viewportHeight: innerHeight,
        horizontalOverflow: element.scrollWidth - element.clientWidth,
        pathOverflow: path.scrollWidth - path.clientWidth,
        footerBottom: footer.bottom,
      };
    });
    expect(geometry.x).toBeGreaterThanOrEqual(0);
    expect(geometry.y).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight);
    expect(geometry.horizontalOverflow).toBeLessThanOrEqual(1);
    expect(geometry.pathOverflow).toBeLessThanOrEqual(1);
    expect(geometry.footerBottom).toBeLessThanOrEqual(geometry.bottom);
    await captureReviewScreenshot(page, info, managed ? "handoff-managed-dialog" : "handoff-directory-dialog");

    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(modelButton).toBeFocused();
    await expect(draft).toHaveValue("Keep this draft until I send it");
    await expect(modelButton).toHaveText(modelLabel);

    await modelButton.click();
    await menu.getByRole("button", { name: "Codex", exact: true }).click();
    await continueButton.click();
    await expect(start).toBeEnabled();
    await start.click();
    await expect(page).toHaveURL(/\/tasks\/handoff-target$/);
    await expect.poll(() => submissions.length).toBe(1);
    expect(creations).toHaveLength(1);
    expect(creations[0].provider).toBe("codex");
    expect(submissions[0].url).toContain("/handoff-target/prompts");
    expect(submissions[0].body.prompt).toBe(prompt);
    expect(submissions.some(({ url }) => url.includes("handoff-source/prompts"))).toBe(false);

    await page.goto(`/tasks/${source.id}`);
    await emitTaskDetailBootstrap(page, sourceDetail);
    if (managed) {
      await expect(page.getByRole("status").filter({ hasText: "This worktree belongs to another Task" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Open the current Task" })).toHaveAttribute("href", "/tasks/handoff-target");
      await expect(page.getByRole("textbox", { name: "Follow-up prompt" })).toBeDisabled();
      await captureReviewScreenshot(page, info, "handoff-source-history");
      await activateActionHint(page, /Open the current workspace owner/);
      await expect(page).toHaveURL(/\/tasks\/handoff-target$/);
    } else {
      await expect(page.getByRole("textbox", { name: "Follow-up prompt" })).toBeEnabled();
    }
  });
}

for (const [from, to, label] of [["codex", "goose", "Goose"], ["goose", "codex", "Codex"]]) {
  test(`browsing from ${from} keeps Task context while the new ${to} conversation starts without it`, { tag: "@server-steady" }, async ({ page }) => {
    await installEventSourceMock(page, { autoOpen: true });
    const detail = taskDetailFixture();
    detail.provider = from;
    detail.workspaceAccess = { mode: "readWrite" };
    detail.task.latestTurnStatus = "completed";
    const models = [
      { provider: "codex", model: "test", displayName: "Codex Test", isDefault: true, efforts: [], speeds: [] },
      { provider: "goose", model: '["openrouter","org/test"]', displayName: "OpenRouter Test", isDefault: false, efforts: [], speeds: [] },
    ];
    const offered = (agent) => models.find((model) => model.provider === agent);
    detail.model = offered(from).model;
    const asked = [];
    const permissions = [];
    page.on("request", (request) => {
      const { pathname, searchParams } = new URL(request.url());
      if (pathname === "/api/agent/models" && searchParams.get("taskId") === detail.taskId) {
        asked.push(searchParams.get("provider"));
      }
      if (pathname === "/api/agent/permissions" && searchParams.get("cwd") === detail.task.cwdPath) {
        permissions.push([searchParams.get("provider"), searchParams.get("model"), searchParams.get("taskId")]);
      }
    });
    await page.route(AGENT_MODELS_ROUTE, (route) => fulfillAgentModels(route, { json: { models } }));
    await page.route(/\/api\/tasks(?:\?|$)/, (route) => route.fulfill({ json: activeTaskProjection([detail.task]) }));
    await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: detail }));

    await page.goto("/tasks/thread-1");
    await emitTaskDetailBootstrap(page, detail);
    const source = page.locator(".task-follow-up-form caffold-turn-options");
    await expect(source.locator(".task-model-button")).toContainText(offered(from).displayName);
    await expect.poll(() => [...asked].sort()).toEqual([...AGENTS].sort());
    await expect.poll(() => permissions).toContainEqual([from, offered(from).model, detail.taskId]);
    await source.locator(".task-model-button").click();
    await source.getByRole("button", { name: label, exact: true }).click();
    await source.getByRole("button", { name: `Continue with ${label}`, exact: true }).click();
    const dialog = formDialog(page, { name: "Continue with another agent" });
    await expect(dialog.getByRole("button", { name: "Continue with selected agent" })).toBeEnabled();
    await expect(dialog.locator(".task-model-button")).toContainText(offered(to).displayName);
    await expect.poll(() => permissions).toContainEqual([to, offered(to).model, null]);
    const options = await dialog.locator("caffold-turn-options").evaluate((el) => el.submissionOptions());
    expect(options).toMatchObject({ provider: to, model: offered(to).model });
  });
}

test("leaving Conversation for Review closes Handoff and keeps the source draft", { tag: "@server-steady" }, async ({ page }) => {
  const detail = taskDetailFixture();
  detail.taskId = detail.task.id = detail.task.taskId = "handoff-leave-pane";
  detail.provider = "claude";
  detail.workspaceAccess = { mode: "readWrite" };
  await installEventSourceMock(page, { autoOpen: true });
  await page.route(AGENT_MODELS_ROUTE, route => fulfillAgentModels(route, { json: {
    models: [
      AGENT_MODELS_FIXTURE.models[0],
      { provider: "claude", model: "claude-model", displayName: "Claude model", isDefault: true, efforts: [], speeds: [] },
    ],
    unavailable: [],
  } }));
  await page.route(/\/api\/tasks(?:\?|$)/, route => route.fulfill({ json: activeTaskProjection([detail.task]) }));
  await page.route("**/api/tasks/handoff-leave-pane", route => route.fulfill({ json: detail }));

  await page.goto("/tasks/handoff-leave-pane");
  await emitTaskDetailBootstrap(page, detail);
  const composer = page.locator(".task-follow-up-form");
  const draft = composer.getByRole("textbox", { name: "Follow-up prompt" });
  await draft.fill("Keep the source draft");
  await composer.getByRole("button", { name: /^Choose model/ }).click();
  await composer.getByRole("button", { name: "Codex", exact: true }).click();
  await composer.getByRole("button", { name: "Continue with Codex", exact: true }).click();
  const dialog = formDialog(page, { name: "Continue with another agent" });
  await expect(dialog).toBeVisible();

  await page.evaluate(() => {
    history.pushState({}, "", "/tasks/handoff-leave-pane/review");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page.locator("caffold-task-review")).toBeVisible();
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(draft).toHaveValue("Keep the source draft");
  await expect(dialog).toBeHidden();
});

test("opening an agent's Settings from the handoff model menu closes Handoff", { tag: "@server-steady" }, async ({ page }) => {
  const detail = taskDetailFixture();
  detail.taskId = detail.task.id = detail.task.taskId = "handoff-settings";
  detail.provider = "claude";
  detail.workspaceAccess = { mode: "readWrite" };
  await installEventSourceMock(page, { autoOpen: true });
  await page.route(AGENT_MODELS_ROUTE, route => fulfillAgentModels(route, { json: {
    models: [
      AGENT_MODELS_FIXTURE.models[0],
      { provider: "claude", model: "claude-model", displayName: "Claude model", isDefault: true, efforts: [], speeds: [] },
    ],
    unavailable: [
      { provider: "copilot", message: "GitHub Copilot CLI is signed out.", installed: true },
    ],
  } }));
  await page.route(/\/api\/tasks(?:\?|$)/, route => route.fulfill({ json: activeTaskProjection([detail.task]) }));
  await page.route("**/api/tasks/handoff-settings", route => route.fulfill({ json: detail }));

  await page.goto("/tasks/handoff-settings");
  await emitTaskDetailBootstrap(page, detail);
  const composer = page.locator(".task-follow-up-form");
  await composer.getByRole("button", { name: /^Choose model/ }).click();
  await composer.getByRole("button", { name: "Codex", exact: true }).click();
  await composer.getByRole("button", { name: "Continue with Codex", exact: true }).click();
  const dialog = formDialog(page, { name: "Continue with another agent" });
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: /^Choose model/ }).click();
  await dialog.getByRole("button", { name: "GitHub Copilot", exact: true }).click();
  await dialog.getByRole("button", { name: "Open GitHub Copilot settings", exact: true }).click();

  await expect(page).toHaveURL(/\/settings\/copilot$/);
  await expect(dialog).toBeHidden();
});

for (const unavailable of [true, false]) {
  test(`keeps the existing model-picker lock for ${unavailable ? "unavailable workspaces" : "active ordinary Tasks"}`, { tag: "@server-steady" }, async ({ page }) => {
    await installEventSourceMock(page, { autoOpen: true });
    await mockAgentModels(page);
    const source = {
      id: "locked-handoff", taskId: "locked-handoff", title: "Inspect the checkout",
      ...canonicalTaskState(unavailable ? "idle" : "active", { latestTurnStatus: unavailable ? "completed" : "inProgress" }),
      cwd: "src", cwdPath: "src", relativeCwd: "", conversationAvailable: true,
      worktree: null, createdMs: 100, updatedMs: 100, recencyMs: 100,
    };
    const detail = {
      provider: "codex", taskId: source.taskId, task: source,
      workspaceAccess: unavailable ? { mode: "unavailable", reason: "The workspace cannot be inspected." } : { mode: "readWrite" },
      syncState: "ready", revision: 1, eventRevision: 1,
      events: [], eventsPage: { nextCursor: null }, eventsRange: { from: null, to: null },
      pendingApprovals: [], historyLoading: false,
    };
    await page.route(/\/api\/tasks(?:\?|$)/, route => route.fulfill({ json: activeTaskProjection([source]) }));
    await page.route(/\/api\/tasks\/locked-handoff(?:\?|$)/, route => route.fulfill({ json: detail }));

    await page.goto(`/tasks/${source.id}`);
    await emitTaskDetailBootstrap(page, detail);
    await expect(page.locator(".task-follow-up-form").getByRole("button", { name: /^Choose model/ })).toBeDisabled();
    await page.getByRole("button", { name: /^Task details/ }).click();
    await expect(page.locator('[data-task-info-action="handoff"]')).toHaveCount(0);
  });
}

test("holds the model picker while Archive is pending and offers handoff again after it fails", { tag: "@server-changes" }, async ({ page }) => {
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  await page.route(AGENT_MODELS_ROUTE, route => fulfillAgentModels(route, { json: {
    models: [AGENT_MODELS_FIXTURE.models[0], { provider: "claude", model: "claude-model", displayName: "Claude model", isDefault: true, efforts: [], speeds: [] }], unavailable: [],
  } }));
  const task = {
    id: "archive-handoff", taskId: "archive-handoff", title: "Retain the checkout",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    cwd: "src", cwdPath: "src", relativeCwd: "", conversationAvailable: true,
    worktree: null, createdMs: 100, updatedMs: 100, recencyMs: 100,
  };
  const detail = {
    provider: "codex", taskId: task.taskId, task, workspaceAccess: { mode: "readWrite" },
    syncState: "ready", revision: 1, eventRevision: 1,
    events: [], eventsPage: { nextCursor: null }, eventsRange: { from: null, to: null },
    pendingApprovals: [], historyLoading: false,
  };
  await page.route(/\/api\/tasks(?:\?|$)/, route => route.fulfill({ json: activeTaskProjection([task]) }));
  await page.route(/\/api\/tasks\/archive-handoff(?:\?|$)/, route => route.fulfill({ json: detail }));
  const pending = Promise.withResolvers();
  let requested = false;
  await page.route("**/api/tasks/archive-handoff/archive", async route => {
    requested = true;
    await pending.promise;
    await route.fulfill({ status: 409, json: { error: "Archive could not finish." } });
  });

  try {
    await page.goto(`/tasks/${task.id}`);
    await emitTaskDetailBootstrap(page, detail);
    const composer = page.locator(".task-follow-up-form");
    const trigger = composer.getByRole("button", { name: /^Choose model/ });
    const picker = composer.locator(".task-model-popover");
    await trigger.click();
    await expect(picker.getByRole("button", { name: "Claude", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /^Task details/ }).click();
    await page.locator('[data-task-info-action="archive"]').click();
    await expect.poll(() => requested).toBe(true);
    await expect(trigger).toBeDisabled();
    await expect(trigger).toHaveAttribute("title", "Unavailable while the Task is archiving.");

    pending.resolve();
    await expect(trigger).toBeEnabled();
    await trigger.click();
    await expect(picker.getByRole("button", { name: "Claude", exact: true })).toBeVisible();
    await picker.getByRole("button", { name: "Claude", exact: true }).click();
    await expect(picker.getByRole("button", { name: "Continue with Claude", exact: true })).toBeVisible();
  } finally { pending.resolve(); }
});
