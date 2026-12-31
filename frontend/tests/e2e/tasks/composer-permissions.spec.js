import { expect, test } from "@playwright/test";
import { actionHintDialog } from "../support/action-hints.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import {
  AGENT_MODELS_ROUTE,
  fulfillAgentModels,
  installAgentCatalog,
} from "../support/agent-catalog-fixture.js";
import {
  createdTaskFixture,
  installTaskApiFixture,
  TASK_PERMISSION_FIXTURE,
  taskDetailFixture,
} from "../support/task-api-fixture.js";
import {
  activeTaskProjection,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  pasteImage,
  routeTaskUploads,
  withAttachedFiles,
} from "../support/task-fixtures.js";

// A Claude installation: the agent names its own modes, and only some of its
// models can work under the one it prefers.
const CLAUDE_MODELS = [
  {
    provider: "claude",
    model: "sonnet",
    displayName: "Sonnet",
    description: "Decides for itself",
    isDefault: true,
    defaultEffort: "high",
    efforts: ["high"],
    speeds: [],
  },
  {
    provider: "claude",
    model: "haiku",
    displayName: "Haiku",
    description: "Does not",
    isDefault: false,
    defaultEffort: null,
    efforts: [],
    speeds: [],
  },
];

// A model that cannot decide for itself is offered the mode withheld rather
// than missing, and is left under the one that asks — which is how the driver
// answers, because a default nobody can use is not a default.
function claudePermissions(model) {
  const auto = model === "sonnet";
  return {
    defaultMode: auto ? "auto" : "default",
    options: [
      {
        mode: "auto",
        label: "Automatic",
        description: "The model decides what needs asking about.",
        allowed: auto,
        dangerous: false,
      },
      {
        mode: "default",
        label: "Ask each time",
        description: "Stops for permission.",
        allowed: true,
        dangerous: false,
      },
    ],
  };
}

// Grok takes a permission mode only as a session/new flag. The catalog says
// so, so a follow-up can show the mode as fixed without the test hard-coding
// the provider in the picker.
const GROK_PERMISSION_FIXED =
  "Grok fixes the permission mode when the conversation starts; start a new Task to change it.";

const GROK_MODELS = [
  {
    provider: "grok",
    model: "grok-4.5",
    displayName: "Grok 4.5",
    description: "Grok 4.5",
    isDefault: true,
    defaultEffort: "xhigh",
    efforts: ["low", "medium", "high", "xhigh"],
    speeds: [],
  },
];

const GROK_PERMISSIONS = {
  defaultMode: "ask",
  fixedWhenConversationStarts: true,
  options: [
    {
      mode: "ask",
      label: "Ask first",
      description: "Grok asks before anything its own policy does not already allow.",
      allowed: true,
      dangerous: false,
    },
    {
      mode: "autoMode",
      label: "Grok decides",
      description: "Grok decides what to allow, and asks nobody.",
      allowed: true,
      dangerous: false,
    },
    {
      mode: "yoloMode",
      label: "Allow all",
      description: "Every tool call runs. Grok does not ask.",
      allowed: true,
      dangerous: true,
    },
  ],
};

async function installGrokAgent(page) {
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, { json: { models: GROK_MODELS, unavailable: [] } }),
  );
  await page.unroute("**/api/agent/permissions*");
  await page.route("**/api/agent/permissions*", (route) =>
    route.fulfill({ json: GROK_PERMISSIONS }),
  );
}

function grokTaskDetail(overrides = {}) {
  return {
    ...taskDetailFixture({
      model: "grok-4.5",
      reasoningEffort: "xhigh",
    }),
    provider: "grok",
    permissionMode: "ask",
    ...overrides,
  };
}

// `answer` receives the model the list was asked for and the route to answer
// on, so a test can delay or refuse one list without restating the agent.
async function installClaudeAgent(page, answer) {
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, { json: { models: CLAUDE_MODELS, unavailable: [] } }),
  );
  await page.unroute("**/api/agent/permissions*");
  await page.route("**/api/agent/permissions*", (route) => {
    const model = new URL(route.request().url()).searchParams.get("model");
    return answer
      ? answer(model, route)
      : route.fulfill({ json: claudePermissions(model) });
  });
}

// Records the body of the one POST that creates a Task.
async function captureTaskCreation(page) {
  const captured = { body: null };
  await page.unroute("**/api/tasks");
  await page.route("**/api/tasks", (route) => {
    if (route.request().method() === "POST") {
      captured.body = route.request().postDataJSON();
      return route.fulfill({ json: createdTaskFixture() });
    }
    return route.fulfill({ json: activeTaskProjection() });
  });
  return captured;
}

// Whether the composer took a submission, and the draft it kept. A held
// submission sends no request to wait for, so the page is asked directly.
function composerSubmission(form) {
  return form.evaluate((element) => ({
    pending: Boolean(
      element.getRootNode().host.activeSubmissionFor(),
    ),
    draft: element.querySelector("textarea[name='prompt']").value,
  }));
}

async function switchWorkspaceMode(page, mode) {
  const button = page.locator(
    `caffold-task-workspace-navigation button[data-workspace-mode="${mode}"]`,
  );
  if (await button.isVisible()) {
    await button.click();
  } else {
    await button.evaluate((element) => element.click());
  }
}

test("composer exposes Codex approval modes and confirms full access", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installTaskApiFixture(page);
  await page.goto("/tasks/new?cwd=src");

  const form = page.locator('.task-new-form[data-task-form="create"]');
  const picker = form.getByRole("button", { name: "Choose approval mode" });
  await expect(picker).toContainText("Auto review");
  await expect
    .poll(() =>
      form
        .locator(".task-composer-toolbar")
        .evaluate((toolbar) => toolbar.scrollWidth <= toolbar.clientWidth + 1),
    )
    .toBe(true);

  await picker.click();
  const permissionPopover = form.getByRole("menu", { name: "Approval modes" });
  await expect(permissionPopover).toBeVisible();
  const permissionPopoverBounds = await permissionPopover.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    // The menu is the turn options', inside the Composer and New Task roots.
    let pane = element;
    while (!pane.matches?.(".tasks-detail-pane")) {
      pane = pane.parentNode ?? pane.host;
    }
    const paneRect = pane.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      paneLeft: paneRect.left,
      paneRight: paneRect.right,
      viewportWidth: document.documentElement.clientWidth,
    };
  });
  expect(permissionPopoverBounds.left).toBeGreaterThanOrEqual(0);
  expect(permissionPopoverBounds.right).toBeLessThanOrEqual(
    permissionPopoverBounds.viewportWidth,
  );
  expect(permissionPopoverBounds.left).toBeGreaterThanOrEqual(
    permissionPopoverBounds.paneLeft,
  );
  expect(permissionPopoverBounds.right).toBeLessThanOrEqual(
    permissionPopoverBounds.paneRight,
  );
  await captureReviewScreenshot(page, testInfo, "tasks-permission-popover");

  await form.getByRole("button", { name: /^Ask for approval/ }).click();
  await expect(form.locator('input[name="permissionMode"]')).toHaveValue(
    "askForApproval",
  );
  await expect(picker).toContainText("Ask approval");

  await picker.click();
  page.once("dialog", (dialog) => dialog.accept());
  await form.getByRole("button", { name: /^Full access/ }).click();
  await expect(form.locator('input[name="permissionMode"]')).toHaveValue("fullAccess");
  await expect(picker).toContainText("Full access");
});

test("Goose permissions show readable choices before the first turn and submit the native key", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await installTaskApiFixture(page, {
    permissions: {
      defaultMode: "approve",
      options: [
        { mode: "caffold:decides", label: "Caffold decides", description: "Asks about everything. OpenAI allows the routine ones.", allowed: true, dangerous: false },
        { mode: "auto", label: "Allow all", description: "Automatically approve tool calls", allowed: true, dangerous: true },
        { mode: "approve", label: "Ask each time", description: "Ask before every tool call", allowed: true, dangerous: false },
        { mode: "smart_approve", label: "Smart approval", description: "Ask only for sensitive tool calls", allowed: true, dangerous: false },
      ],
    },
  });
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) => fulfillAgentModels(route, { json: {
    models: [{ provider: "goose", model: "test", displayName: "OpenRouter · Test", isDefault: true, efforts: [], speeds: [] }],
    unavailable: [],
  } }));
  await page.goto("/tasks/new?cwd=src");
  const form = page.locator(".task-new-form");
  const trigger = form.locator(".task-permission-button");
  await expect(trigger).toHaveAttribute("title", "Ask each time");
  await trigger.click();
  const menu = form.locator(".task-permission-popover");
  const labels = menu.locator("[data-permission-mode] strong");
  await expect(labels).toHaveText(["Caffold decides", "Allow all", "Ask each time", "Smart approval"]);
  await setPageDisplayLocale(page, "ko");
  await expect(labels).toHaveText(["Caffold가 결정", "모두 허용", "매번 묻기", "스마트 승인"]);
  await expect(trigger).toHaveAttribute("title", "매번 묻기");
  const auto = menu.locator('[data-permission-mode="auto"]');
  await expect(auto).toHaveAccessibleName(/모두 허용.*도구 호출을 자동으로 승인합니다/);
  await expect(menu.locator('[data-permission-mode="approve"]')).toHaveAttribute("aria-pressed", "true");
  await expect(menu.locator('[data-permission-mode="smart_approve"] small')).toHaveText("민감한 도구 호출에만 승인을 요청합니다.");
  await expect.poll(() => menu.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await captureReviewScreenshot(page, testInfo, "goose-permissions");

  let confirmation;
  page.once("dialog", async (dialog) => {
    confirmation = dialog.message();
    await dialog.dismiss();
  });
  // A mouse click can focus the option itself. A scripted click does not, so
  // this focus is the one the menu returns after the cancellation.
  await auto.evaluate((option) => option.click());
  await expect(auto).toBeFocused();
  expect(confirmation).toContain("Goose가 묻지 않고 도구 호출을 승인합니다.");
  const mode = form.locator('input[name="permissionMode"]');
  await expect(mode).toHaveValue("approve");
  await menu.locator('[data-permission-mode="smart_approve"]').press("Enter");
  await expect(mode).toHaveValue("smart_approve");
  await expect(menu).toBeHidden();
  await expect(trigger).toHaveAttribute("title", "스마트 승인");
});

test("offers a mode Caffold has no wording for, under the agent's own name", { tag: "@server-steady" }, async ({
  page,
}) => {
  // An agent names its own permission modes and sends a label with each one.
  // A mode this build has never heard of has to stay choosable and has to read
  // as itself — labelling it with a mode we do know would tell the person the
  // agent is doing something it is not.
  await installTaskApiFixture(page, {
    permissions: {
      defaultMode: "acceptEdits",
      options: [
        {
          mode: "acceptEdits",
          label: "Accept edits",
          description: "Apply file edits without asking, and ask before running commands.",
          allowed: true,
          dangerous: false,
        },
        {
          mode: "plan",
          label: "Plan only",
          description: "Work out an approach without changing anything.",
          allowed: true,
          dangerous: false,
        },
        {
          mode: "bypassPermissions",
          label: "Bypass permissions",
          description: "Run without asking for anything.",
          allowed: true,
          dangerous: true,
        },
      ],
    },
  });
  await page.goto("/tasks/new?cwd=src");

  const form = page.locator('.task-new-form[data-task-form="create"]');
  const picker = form.getByRole("button", { name: "Choose approval mode" });
  // No compact wording exists for this one, so the agent's own label stands in
  // rather than a mode Caffold happens to know.
  await expect(picker).toContainText("Accept edits");
  await expect(picker).not.toContainText("Ask approval");

  await picker.click();
  const permissionPopover = form.getByRole("menu", { name: "Approval modes" });
  await expect(permissionPopover.getByRole("button")).toHaveCount(3);
  await expect(permissionPopover).toContainText("Plan only");
  await expect(permissionPopover).toContainText("Bypass permissions");

  page.once("dialog", (dialog) => dialog.accept());
  await form.getByRole("button", { name: /^Bypass permissions/ }).click();
  await expect(form.locator('input[name="permissionMode"]')).toHaveValue(
    "bypassPermissions",
  );
  await expect(picker).toContainText("Bypass permissions");
});

test("model options use native popover dismissal and return focus to their trigger", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await page.goto("/tasks/new?cwd=src");

  const form = page.locator('.task-new-form[data-task-form="create"]');
  const trigger = form.getByRole("button", { name: /Choose model/ });
  const popover = form.getByRole("menu", { name: /Model.*options/ });
  await trigger.click();
  await expect(popover).toBeVisible();
  expect(
    await popover.evaluate((element) => ({
      mode: element.getAttribute("popover"),
      open: element.matches(":popover-open"),
      target: element.id,
    })),
  ).toEqual({
    mode: "auto",
    open: true,
    target: await trigger.getAttribute("popovertarget"),
  });

  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.click();
  await form.getByRole("textbox", { name: "New task prompt" }).click();
  await expect(popover).toBeHidden();
});

test("an untouched approval mode is the mode a new task starts under", { tag: "@server-steady" }, async ({ page }) => {
  // The picker shows the mode the agent said it works under, and a person who
  // accepts it never touches the control. Leaving it out of the request would
  // start the Task under whatever the agent falls back to when nobody says,
  // which is not what the composer showed.
  await installTaskApiFixture(page);
  const created = await captureTaskCreation(page);

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  await expect(
    form.getByRole("button", { name: "Choose approval mode" }),
  ).toContainText("Auto review");
  await form.getByRole("textbox", { name: "New task prompt" }).fill("Inspect the task");
  await form.getByRole("textbox", { name: "New task prompt" }).press("Enter");

  await expect.poll(() => created.body).not.toBeNull();
  expect(created.body).toMatchObject({ permissionMode: "approveForMe" });
  expect(created.body.speed).toBe("default");
});

test("explicit approval mode is sent with a new task prompt", { tag: "@server-steady" }, async ({ page }) => {
  await installTaskApiFixture(page);
  await page.unroute("**/api/agent/permissions*");
  await page.route("**/api/agent/permissions*", (route) =>
    route.fulfill({
      json: {
        ...TASK_PERMISSION_FIXTURE,
        defaultMode: "askForApproval",
      },
    }),
  );
  await page.unroute("**/api/tasks");
  let submittedBody = null;
  let promptBody = null;
  await page.route("**/api/tasks", (route) => {
    if (route.request().method() === "POST") {
      submittedBody = route.request().postDataJSON();
      return route.fulfill({ json: createdTaskFixture() });
    }
    return route.fulfill({ json: activeTaskProjection() });
  });
  await page.route("**/api/tasks/*/prompts", (route) => {
    promptBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-created-permission",
        userMessageId: "message-created-permission",
        steered: false,
      },
    });
  });

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const picker = form.getByRole("button", { name: "Choose approval mode" });
  await expect(picker).toContainText("Ask approval");
  await picker.click();
  await form.getByRole("button", { name: /^Approve for me/ }).click();
  await form.getByRole("textbox", { name: "New task prompt" }).fill("Inspect the task");
  await form.getByRole("textbox", { name: "New task prompt" }).press("Enter");

  await expect.poll(() => submittedBody).not.toBeNull();
  expect(submittedBody).toMatchObject({
    titleSource: "Inspect the task",
    permissionMode: "approveForMe",
  });
  await expect.poll(() => promptBody).not.toBeNull();
  expect(promptBody).toMatchObject({
    prompt: "Inspect the task",
    permissionMode: "approveForMe",
    activeTurnId: null,
  });
});

test("new tasks start in Normal mode and submit an explicit Fast choice", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await page.unroute("**/api/tasks");
  let submittedBody = null;
  let promptBody = null;
  await page.route("**/api/tasks", (route) => {
    if (route.request().method() === "POST") {
      submittedBody = route.request().postDataJSON();
      return route.fulfill({ json: createdTaskFixture({ speed: "priority" }) });
    }
    return route.fulfill({ json: activeTaskProjection() });
  });
  await page.route("**/api/tasks/*/prompts", (route) => {
    promptBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-created-1",
        userMessageId: "message-created-1",
        steered: false,
      },
    });
  });

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const modelPicker = form.getByRole("button", { name: /Choose model/ });
  await expect(form.locator('input[name="speed"]')).toHaveValue("default");
  await expect(form.locator(".task-model-speed")).toHaveCount(0);
  await expect(modelPicker).not.toHaveClass(/\bhas-speed\b/);
  const normalGridColumns = await modelPicker.evaluate(
    (button) => getComputedStyle(button).gridTemplateColumns.split(" ").length,
  );
  expect(normalGridColumns).toBe(2);

  await modelPicker.click();
  const modelMenu = form.getByRole("menu", {
    name: "Model, reasoning, and speed options",
  });
  await expect(modelMenu.getByText("Speed", { exact: true })).toBeVisible();
  const normalOption = modelMenu.locator('[data-speed="default"]');
  await expect(normalOption.locator(".task-option-check")).toBeVisible();
  const normalOptionMetrics = await normalOption.evaluate((option) => {
    const rootStyle = getComputedStyle(document.documentElement);
    const expectedHeight = Math.max(
      Number.parseFloat(rootStyle.fontSize) * 2.125,
      Number.parseFloat(
        rootStyle.getPropertyValue("--interface-target-floor"),
      ) - 2,
    );
    return {
      fontWeight: getComputedStyle(option.querySelector("strong")).fontWeight,
      heightDelta: option.getBoundingClientRect().height - expectedHeight,
    };
  });
  expect(normalOptionMetrics.fontWeight).toBe("600");
  expect(normalOptionMetrics.heightDelta).toBeCloseTo(0, 1);

  await modelMenu.locator('[data-speed="priority"]').click();
  await expect(form.locator('input[name="speed"]')).toHaveValue("priority");
  await expect(form.locator(".task-model-speed")).toHaveAttribute(
    "title",
    "Fast",
  );
  await expect(modelPicker).toHaveClass(/\bhas-speed\b/);
  const fastGridColumns = await modelPicker.evaluate(
    (button) => getComputedStyle(button).gridTemplateColumns.split(" ").length,
  );
  expect(fastGridColumns).toBe(3);
  const fastIconMetrics = await form
    .locator(".task-model-speed-icon")
    .evaluate((icon) => ({
      fill: getComputedStyle(icon).fill,
      color: getComputedStyle(icon).color,
      size: icon.getBoundingClientRect().width,
      rootFontSize: Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      ),
    }));
  expect(fastIconMetrics.fill).toBe(fastIconMetrics.color);
  expect(fastIconMetrics.size / fastIconMetrics.rootFontSize).toBeCloseTo(
    0.75,
    2,
  );

  await form.getByRole("textbox", { name: "New task prompt" }).fill("Use Fast mode");
  await form.getByRole("textbox", { name: "New task prompt" }).press("Enter");
  await expect.poll(() => submittedBody).not.toBeNull();
  expect(submittedBody.speed).toBe("priority");
  await expect.poll(() => promptBody).not.toBeNull();
  expect(promptBody.speed).toBe("priority");

  await expect(page).toHaveURL(/\/tasks\/thread-1$/);
  await page.locator("caffold-tasks-page").evaluate((element) => {
    element.requestNewTaskRoute();
  });
  const nextForm = page.locator('.task-new-form[data-task-form="create"]');
  await expect(nextForm.locator('input[name="speed"]')).toHaveValue("default");
  await expect(nextForm.locator(".task-model-speed")).toHaveCount(0);
});

test("a model's Ultrafast is chosen and sent like Fast and drawn as a rocket", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: [
          {
            provider: "codex",
            model: "gpt-test",
            displayName: "GPT Test",
            description: "Test model",
            isDefault: true,
            defaultEffort: "medium",
            efforts: ["medium", "xhigh"],
            speeds: [
              { id: "priority", name: "Fast", description: "2x speed" },
              { id: "ultrafast", name: "Ultrafast", description: "Fastest" },
            ],
          },
        ],
        unavailable: [],
      },
    }),
  );
  await page.unroute("**/api/tasks");
  let submittedBody = null;
  let promptBody = null;
  await page.route("**/api/tasks", (route) => {
    if (route.request().method() === "POST") {
      submittedBody = route.request().postDataJSON();
      return route.fulfill({ json: createdTaskFixture({ speed: "ultrafast" }) });
    }
    return route.fulfill({ json: activeTaskProjection() });
  });
  await page.route("**/api/tasks/*/prompts", (route) => {
    promptBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-created-1",
        userMessageId: "message-created-1",
        steered: false,
      },
    });
  });

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const modelPicker = form.getByRole("button", { name: /Choose model/ });
  const modelMenu = form.getByRole("menu", {
    name: "Model, reasoning, and speed options",
  });
  // The paths the Lucide stub in browser-defaults draws for Zap and Rocket.
  const zap = form.locator('.task-model-speed-icon path[d^="M4 14a1 1 0 0 1-.78-1.63"]');
  const rocket = form.locator('.task-model-speed-icon path[d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"]');
  await modelPicker.click();
  await expect(modelMenu.locator("[data-speed] strong")).toHaveText(["Normal", "Fast", "Ultrafast"]);
  await modelMenu.locator('[data-speed="priority"]').click();
  await expect(form.locator(".task-model-speed")).toHaveAttribute("title", "Fast");
  await expect(zap).toHaveCount(1);
  await expect(rocket).toHaveCount(0);

  await modelPicker.click();
  await modelMenu.locator('[data-speed="ultrafast"]').click();
  await expect(form.locator('input[name="speed"]')).toHaveValue("ultrafast");
  await expect(form.locator(".task-model-speed")).toHaveAttribute("title", "Ultrafast");
  await expect(modelPicker).toHaveAttribute("title", "GPT Test · medium · Ultrafast");
  await expect(rocket).toHaveCount(1);
  await expect(zap).toHaveCount(0);

  await form.getByRole("textbox", { name: "New task prompt" }).fill("Use Ultrafast");
  await form.getByRole("textbox", { name: "New task prompt" }).press("Enter");
  await expect.poll(() => submittedBody).not.toBeNull();
  expect(submittedBody.speed).toBe("ultrafast");
  await expect.poll(() => promptBody).not.toBeNull();
  expect(promptBody.speed).toBe("ultrafast");
});

test("resets option-only New Task selections after Settings navigation", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await page.unroute("**/api/tasks");
  let submittedBody = null;
  await page.route("**/api/tasks", (route) => {
    if (route.request().method() === "POST") {
      submittedBody = route.request().postDataJSON();
      return route.fulfill({ json: createdTaskFixture() });
    }
    return route.fulfill({ json: activeTaskProjection() });
  });

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const modelPicker = form.getByRole("button", { name: /Choose model/ });
  await modelPicker.click();
  await form.locator('[data-speed="priority"]').click();
  await expect(form.locator('input[name="speed"]')).toHaveValue("priority");

  await switchWorkspaceMode(page, "settings");
  await expect(page).toHaveURL("/settings");
  await switchWorkspaceMode(page, "tasks");
  await expect(page).toHaveURL("/tasks/new?cwd=src");
  await expect(form.locator('input[name="speed"]')).toHaveValue("default");
  await expect(form.locator(".task-model-speed")).toHaveCount(0);

  const prompt = form.getByRole("textbox", { name: "New task prompt" });
  await prompt.fill("Use the reset Normal mode");
  await prompt.press("Enter");
  await expect.poll(() => submittedBody).not.toBeNull();
  expect(submittedBody.speed).toBe("default");
});

test("preserves and clears New Task options with their meaningful draft", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const modelPicker = form.getByRole("button", { name: /Choose model/ });
  const permissionPicker = form.getByRole("button", {
    name: "Choose approval mode",
  });
  const prompt = form.getByRole("textbox", { name: "New task prompt" });

  await modelPicker.click();
  await form.locator('[data-effort="xhigh"]').click();
  await modelPicker.click();
  await form.locator('[data-speed="priority"]').click();
  await permissionPicker.click();
  await form.getByRole("button", { name: /^Ask for approval/ }).click();
  await prompt.fill("Keep this complete draft snapshot");
  await pasteImage(prompt, "draft-snapshot.png");

  await switchWorkspaceMode(page, "settings");
  await expect(page).toHaveURL("/settings");
  await switchWorkspaceMode(page, "tasks");
  await expect(page).toHaveURL("/tasks/new?cwd=src");
  await expect(prompt).toHaveValue("Keep this complete draft snapshot");
  await expect(form.locator(".task-composer-attachment")).toHaveCount(1);
  await expect(form.locator('input[name="model"]')).toHaveValue("gpt-test");
  await expect(form.locator('input[name="effort"]')).toHaveValue("xhigh");
  await expect(form.locator('input[name="speed"]')).toHaveValue("priority");
  await expect(form.locator('input[name="permissionMode"]')).toHaveValue(
    "askForApproval",
  );

  await prompt.fill("");
  await form
    .getByRole("button", { name: "Remove draft-snapshot.png" })
    .click();
  await switchWorkspaceMode(page, "settings");
  await expect(page).toHaveURL("/settings");
  await switchWorkspaceMode(page, "tasks");
  await expect(page).toHaveURL("/tasks/new?cwd=src");
  await expect(prompt).toHaveValue("");
  await expect(form.locator(".task-composer-attachment")).toHaveCount(0);
  await expect(form.locator('input[name="model"]')).toHaveValue("gpt-test");
  await expect(form.locator('input[name="effort"]')).toHaveValue("medium");
  await expect(form.locator('input[name="speed"]')).toHaveValue("default");
  await expect(form.locator('input[name="permissionMode"]')).toHaveValue(
    "approveForMe",
  );
  expect(
    await form.locator("caffold-turn-options").evaluate((element) =>
      element.snapshot(),
    ),
  ).toMatchObject({
    modelExplicit: false,
    speedExplicit: false,
    permissionExplicit: false,
  });
});

test("a speed change survives Task switching without a message", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const makeDetail = (taskId, title) => {
    const detail = taskDetailFixture({
      model: "gpt-test",
      reasoningEffort: "medium",
      speed: "default",
    });
    detail.taskId = taskId;
    detail.task = {
      ...detail.task,
      id: taskId,
      taskId,
      title,
      preview: `${title} preview`,
    };
    return detail;
  };
  const detailA = makeDetail("thread_option_a", "Option Task A");
  const detailB = makeDetail("thread_option_b", "Option Task B");
  await acceptTaskSetting(page, detailA);
  const details = new Map([
    [detailA.taskId, detailA],
    [detailB.taskId, detailB],
  ]);
  await page.unroute("**/api/tasks");
  await page.route("**/api/tasks", (route) =>
    route.fulfill({
      json: activeTaskProjection([detailB.task, detailA.task]),
    }),
  );
  await page.route(/\/api\/tasks\/thread_option_[ab](?:\?|$)/, (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-1);
    return route.fulfill({ json: details.get(taskId) });
  });
  await page.route(/\/api\/tasks\/thread_option_[ab]\/stream(?:\?|$)/, (route) =>
    route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" }),
  );

  await page.goto("/tasks/thread_option_a?cwd=src");
  await emitTaskDetailBootstrap(page, detailA);
  const tasksPage = page.locator("caffold-tasks-page");
  const form = tasksPage.locator(
    '.task-follow-up-form[data-task-form="follow-up"]',
  );
  const modelPicker = form.getByRole("button", { name: /Choose model/ });
  await modelPicker.click();
  await form.locator('[data-speed="priority"]').click();
  await expect(form.locator('input[name="speed"]')).toHaveValue("priority");

  const originalComposer = await tasksPage.locator("caffold-follow-up-composer-dock caffold-composer").elementHandle();
  const navigator = page.locator("caffold-task-navigator");
  await navigator
    .locator('.task-row[data-task-id="thread_option_b"]')
    .click();
  await emitTaskDetailBootstrap(page, detailB);
  await expect(page).toHaveURL("/tasks/thread_option_b");
  expect(
    await originalComposer.evaluate((composer) => ({
      connected: composer.isConnected,
      restorable: composer.hasRestorableState(),
      options: composer.turnOptions().snapshot(),
    })),
  ).toEqual({
    connected: false,
    restorable: false,
    options: {
      model: "gpt-test",
      effort: "medium",
      speed: "priority",
      permissionMode: "approveForMe",
      modelExplicit: false,
      speedExplicit: false,
      permissionExplicit: false,
    },
  });

  await navigator
    .locator('.task-row[data-task-id="thread_option_a"]')
    .click();
  await emitTaskDetailBootstrap(page, detailA);
  await expect(page).toHaveURL("/tasks/thread_option_a");
  await expect(form.locator('input[name="speed"]')).toHaveValue("priority");
  await expect(form.locator(".task-model-speed")).toHaveCount(1);
});

test("an external speed change updates the open Composer without submitting its draft", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture({ model: "gpt-test", reasoningEffort: "medium" });
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: detail }));
  const writes = [];
  await page.route(/\/api\/tasks\/thread-1\/(settings|prompts)$/, (route) => {
    writes.push(route.request().url());
    return route.abort();
  });

  await page.goto("/tasks/thread-1");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator(".task-follow-up-form");
  const draft = form.getByRole("textbox", { name: "Follow-up prompt" });
  await draft.fill("Still editing");
  await expect(form.locator('input[name="speed"]')).toHaveValue("default");

  await page.evaluate((state) => {
    window.__caffoldTaskSse.source(state.taskId).emit("task-state", state);
  }, { ...detail, revision: detail.revision + 1, speed: "priority" });
  await expect(form.locator(".task-model-button")).toHaveAttribute("title", /Fast/);
  await expect(form.locator('input[name="speed"]')).toHaveValue("priority");
  await expect(draft).toHaveValue("Still editing");
  expect(writes).toEqual([]);
});

test("a missing model waits for a direct selection before sending", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture({ model: "missing" });
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: detail }));
  const changes = await acceptTaskSetting(page, detail);

  await page.goto("/tasks/thread-1");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator(".task-follow-up-form");
  const picker = form.locator(".task-model-button");
  await expect(picker).toContainText("Unavailable");
  await form.getByRole("textbox", { name: "Follow-up prompt" }).fill("Keep this");
  await expect(form.getByRole("button", { name: "Send prompt" })).toBeDisabled();
  await picker.click();
  await expect(form.locator('[data-model="gpt-test"]')).toBeVisible();
  expect(changes).toHaveLength(0);

  await form.locator('[data-model="gpt-test"]').click();
  await expect(picker.locator(".task-model-name")).toHaveText("Test");
  await expect(form.getByRole("button", { name: "Send prompt" })).toBeEnabled();
  expect(changes.map(({ change }) => change)).toEqual([{ model: "gpt-test" }]);
});

async function acceptTaskSetting(page, detail) {
  const requests = [];
  await page.route(`**/api/tasks/${detail.taskId}/settings`, (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const { change } = body;
    const settings = {
      model: detail.model,
      effort: detail.reasoningEffort,
      speed: detail.speed,
      permissionMode: detail.permissionMode,
      ...change,
    };
    if (change.model === "haiku") settings.effort = null;
    Object.assign(detail, {
      revision: detail.revision + 1,
      model: settings.model,
      reasoningEffort: settings.effort,
      speed: settings.speed,
      permissionMode: settings.permissionMode,
    });
    return route.fulfill({ json: { revision: detail.revision, settings } });
  });
  return requests;
}

test("approval modes follow the agent the chosen model belongs to", { tag: "@server-steady" }, async ({
  page,
}) => {
  // The ways an agent can be allowed to work are its own. A list left over
  // from the previous choice offers modes the chosen agent never heard of.
  await installTaskApiFixture(page);
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: [
          {
            provider: "codex",
            model: "gpt-test",
            displayName: "GPT Test",
            description: "A Codex model",
            isDefault: true,
            defaultEffort: "medium",
            efforts: ["medium"],
            speeds: [],
          },
          {
            provider: "claude",
            model: "opus",
            displayName: "Opus",
            description: "A Claude model",
            isDefault: false,
            defaultEffort: "high",
            efforts: ["high"],
            speeds: [],
          },
        ],
        unavailable: [],
      },
    }),
  );
  await page.unroute("**/api/agent/permissions*");
  await page.route("**/api/agent/permissions*", (route) => {
    const provider = new URL(route.request().url()).searchParams.get("provider");
    return route.fulfill({
      json:
        provider === "claude"
          ? {
              defaultMode: "default",
              options: [
                {
                  mode: "default",
                  label: "Ask each time",
                  description: "Stops for permission.",
                  allowed: true,
                  dangerous: false,
                },
                {
                  mode: "acceptEdits",
                  label: "Accept edits",
                  description: "Edits files without asking.",
                  allowed: true,
                  dangerous: false,
                },
              ],
            }
          : TASK_PERMISSION_FIXTURE,
    });
  });

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const permissionButton = form.getByRole("button", { name: "Choose approval mode" });
  await expect(permissionButton).toContainText("Auto review");

  const modelButton = form.locator(".task-model-button");
  await modelButton.click();
  await form.locator('[data-turn-options-action="browse-provider"][data-provider="claude"]').click();
  await form.locator('.task-model-popover [data-model="opus"]').click();

  await expect(
    permissionButton,
    "a Claude model brings Claude's modes",
  ).toContainText("Ask each time");
  await permissionButton.click();
  const permissionPopover = form.locator(".task-permission-popover");
  await expect(
    permissionPopover.locator('[data-permission-mode="acceptEdits"]'),
  ).toBeVisible();
  await expect(
    permissionPopover.locator('[data-permission-mode="approveForMe"]'),
    "and leaves none of Codex's behind",
  ).toHaveCount(0);
});

test("a Muse model keeps its own reasoning choices open until a level is picked", { tag: ["@server-steady", "@webkit"] }, async ({ page }) => {
  await installTaskApiFixture(page, {
    permissions: {
      defaultMode: ":ask-me",
      options: [{ mode: ":ask-me", label: "Ask", description: "Ask before tools", allowed: true, dangerous: false }],
    },
  });
  const created = await captureTaskCreation(page);
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: [
          {
            provider: "muse", model: "muse-spark-1.2", displayName: "muse-spark-1.2",
            isDefault: true, defaultEffort: "xhigh",
            efforts: ["minimal", "low", "medium", "high", "xhigh"], speeds: [],
          },
          {
            provider: "muse", model: "muse-ember-1.1", displayName: "muse-ember-1.1",
            isDefault: false, defaultEffort: "max",
            efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], speeds: [],
          },
        ],
      },
    }),
  );

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const picker = form.getByRole("button", { name: /Choose model/ });
  await expect(picker).toContainText("xhigh");

  await picker.press("Enter");
  const menu = form.getByRole("menu");
  await expect(menu.locator('[data-effort="max"]')).toHaveCount(0);
  await menu.locator('[data-model="muse-ember-1.1"]').press("Enter");
  await expect(menu).toBeVisible();
  await expect(menu.locator("[data-effort] strong")).toHaveText([
    "minimal", "low", "medium", "high", "xhigh", "max",
  ]);
  await expect(menu.locator('[data-effort="max"]')).toHaveAttribute("aria-pressed", "true");
  await expect(menu.locator("[data-speed]")).toHaveCount(0);

  await menu.locator('[data-effort="medium"]').press("Enter");
  await expect(menu).toBeHidden();
  await expect(picker).toBeFocused();
  await expect(picker).toContainText("medium");

  const prompt = form.getByRole("textbox", { name: "New task prompt" });
  await prompt.fill("Check my selection");
  await prompt.press("Enter");
  await expect.poll(() => created.body).toMatchObject({
    provider: "muse", model: "muse-ember-1.1", effort: "medium",
  });
});

test("a model that works at one depth offers no depth to choose", { tag: "@all-viewports" }, async ({
  page,
}) => {
  // Haiku carries no effort levels. An empty "Reasoning level" section and a
  // summary reading "Haiku · Reasoning" both present a choice that is not one.
  await installTaskApiFixture(page);
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: [
          {
            provider: "claude",
            model: "haiku",
            displayName: "Haiku",
            description: "Fastest for quick answers",
            isDefault: true,
            defaultEffort: null,
            efforts: [],
            speeds: [],
          },
        ],
        unavailable: [],
      },
    }),
  );

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const modelPicker = form.getByRole("button", { name: /Choose model/ });
  await expect(modelPicker).toContainText("Haiku");
  await expect(modelPicker, "no depth is not a depth named Reasoning").not.toContainText(
    "Reasoning",
  );
  await expect(modelPicker).toHaveAttribute("aria-label", "Choose model");

  const columns = await modelPicker.evaluate(
    (button) => getComputedStyle(button).gridTemplateColumns.split(" ").length,
  );
  expect(columns, "a column held open for a depth that is not shown reads as padding").toBe(1);

  await modelPicker.click();
  const modelMenu = form.getByRole("menu", { name: "Model options" });
  await expect(modelMenu.getByText("Haiku", { exact: true })).toBeVisible();
  await expect(
    modelMenu.getByText("Reasoning level", { exact: true }),
    "an empty section is a choice that is not one",
  ).toHaveCount(0);
});

test("approval modes follow the model, not only the agent", { tag: "@server-steady" }, async ({
  page,
}) => {
  // Only some models can decide permissions for themselves, and the agent
  // refuses the mode at the moment a turn starts. The list has to change with
  // the choice rather than offer something that will fail later.
  await installTaskApiFixture(page);
  await installClaudeAgent(page);

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const permissionPicker = form.getByRole("button", { name: "Choose approval mode" });
  await permissionPicker.click();
  const permissionPopover = form.locator(".task-permission-popover");
  const auto = permissionPopover.locator('[data-permission-mode="auto"]');
  await expect(auto).toBeVisible();
  await expect(auto, "a model that can decide offers it").toBeEnabled();
  await page.keyboard.press("Escape");

  const modelPicker = form.getByRole("button", { name: /Choose model/ });
  await modelPicker.click();
  await form.locator('.task-model-popover [data-model="haiku"]').click();

  await permissionPicker.click();
  await expect(
    auto,
    "a model that cannot shows it withheld rather than missing",
  ).toBeVisible();
  await expect(auto).toBeDisabled();
});

test("the mode a new task starts under follows the model, not the agent's own default", { tag: "@server-steady" }, async ({
  page,
}) => {
  // The agent withholds its preferred mode from a model that cannot work under
  // it and names the one that asks instead. A request carrying the withheld
  // name would be refused at the moment the turn starts.
  await installTaskApiFixture(page);
  await installClaudeAgent(page);
  const created = await captureTaskCreation(page);

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const permissionPicker = form.getByRole("button", { name: "Choose approval mode" });
  await expect(permissionPicker).toContainText("Automatic");

  await form.getByRole("button", { name: /Choose model/ }).click();
  await form.locator('.task-model-popover [data-model="haiku"]').click();
  await expect(permissionPicker).toContainText("Ask each time");

  await form.getByRole("textbox", { name: "New task prompt" }).fill("Inspect the task");
  await form.getByRole("textbox", { name: "New task prompt" }).press("Enter");

  await expect.poll(() => created.body).not.toBeNull();
  expect(created.body).toMatchObject({
    model: "haiku",
    permissionMode: "default",
  });
});

test("an unreadable mode list reads as unavailable and holds the prompt", { tag: "@all-viewports" }, async ({
  page,
}) => {
  // A list that cannot be read is a failure to show, not a gap to fill with
  // whatever the agent might do: the prompt waits, and the control says why.
  await installTaskApiFixture(page);
  await installClaudeAgent(page, (model, route) =>
    route.fulfill({
      status: 503,
      json: {
        error: {
          code: "claude_unavailable",
          message: "Claude could not be reached.",
        },
      },
    }),
  );
  const created = await captureTaskCreation(page);

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const permissionPicker = form.getByRole("button", { name: "Choose approval mode" });
  await expect(permissionPicker).toContainText("Unavailable");
  await expect(permissionPicker).toHaveAttribute(
    "title",
    "Permission modes could not be loaded. Claude could not be reached.",
  );
  // A label this toolbar has not had to fit before, at every width.
  await expect
    .poll(() =>
      form
        .locator(".task-composer-toolbar")
        .evaluate((toolbar) => toolbar.scrollWidth <= toolbar.clientWidth + 1),
    )
    .toBe(true);

  await permissionPicker.click();
  await expect(form.locator(".task-permission-popover")).toContainText(
    "Reload the page to try again.",
  );
  await page.keyboard.press("Escape");

  const prompt = form.getByRole("textbox", { name: "New task prompt" });
  await prompt.fill("Inspect the task");
  await expect(form.getByRole("button", { name: "Start task" })).toBeDisabled();
  await prompt.press("Enter");
  expect(await composerSubmission(form)).toEqual({
    pending: false,
    draft: "Inspect the task",
  });
  expect(created.body).toBeNull();
});

test("a new task waits for the chosen model's mode list before it starts", { tag: "@server-changes" }, async ({
  page,
}) => {
  // A list in flight describes the model chosen before this one. The task
  // waits for the list that describes the chosen model, so it starts under a
  // mode that model offers.
  await installTaskApiFixture(page);
  const asked = Promise.withResolvers();
  const answered = Promise.withResolvers();
  await installClaudeAgent(page, async (model, route) => {
    if (model === "haiku") {
      asked.resolve();
      await answered.promise;
    }
    return route.fulfill({ json: claudePermissions(model) });
  });
  const created = await captureTaskCreation(page);

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const prompt = form.getByRole("textbox", { name: "New task prompt" });
  const start = form.getByRole("button", { name: "Start task" });
  await prompt.fill("Inspect the task");
  await expect(start).toBeEnabled();
  await expect(
    form.getByRole("button", { name: "Choose approval mode" }),
  ).toContainText("Automatic");

  await form.getByRole("button", { name: /Choose model/ }).click();
  await form.locator('.task-model-popover [data-model="haiku"]').click();
  await asked.promise;
  await expect(start).toBeDisabled();
  await prompt.press("Enter");
  expect(await composerSubmission(form)).toEqual({
    pending: false,
    draft: "Inspect the task",
  });

  answered.resolve();
  await expect(start).toBeEnabled();
  await prompt.press("Enter");

  await expect.poll(() => created.body).not.toBeNull();
  expect(created.body).toMatchObject({
    model: "haiku",
    permissionMode: "default",
  });
});

test("switching to a model without Fast support normalizes to Normal and hides Speed", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: [
          {
            provider: "codex",
            model: "gpt-fast",
            displayName: "GPT Fast",
            description: "Fast-capable model",
            isDefault: true,
            defaultEffort: "low",
            efforts: ["low"],
            speeds: [{ id: "priority", name: "Fast", description: null }],
          },
          {
            provider: "codex",
            model: "gpt-normal-only",
            displayName: "GPT Normal Only",
            description: "Normal-only model",
            isDefault: false,
            defaultEffort: "low",
            efforts: ["low"],
            speeds: [],
          },
        ],
        unavailable: [],
      },
    }),
  );

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const picker = form.getByRole("button", { name: /Choose model/ });
  await picker.click();
  await form.locator('[data-speed="priority"]').click();
  await expect(form.locator('input[name="speed"]')).toHaveValue("priority");

  await picker.click();
  await form.locator('[data-model="gpt-normal-only"]').click();
  await expect(form.locator('input[name="speed"]')).toHaveValue("default");
  await expect(form.locator(".task-model-speed")).toHaveCount(0);
  await expect(form.locator(".task-model-popover")).toBeVisible();
  await expect(
    form.getByRole("menu", { name: /Model.*options/ }).getByText("Speed", {
      exact: true,
    }),
  ).toHaveCount(0);
});

test("new task submission stays single-flight and restores local input after rejection", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await page.unroute("**/api/tasks");
  let releaseFirstRequest;
  const firstRequestGate = new Promise((resolve) => {
    releaseFirstRequest = resolve;
  });
  const submittedBodies = [];
  let initialPromptBody = null;
  let adoptedDetailReads = 0;
  await page.route("**/api/tasks/thread-1", (route) => {
    adoptedDetailReads += 1;
    return route.fulfill({ json: taskDetailFixture() });
  });
  await page.route("**/api/tasks", async (route) => {
    if (route.request().method() !== "POST") {
      return route.fulfill({ json: activeTaskProjection() });
    }
    submittedBodies.push(route.request().postDataJSON());
    if (submittedBodies.length === 1) {
      await firstRequestGate;
      return route.fulfill({
        status: 503,
        json: { error: "Create request rejected" },
      });
    }
    return route.fulfill({ json: createdTaskFixture() });
  });
  await page.route("**/api/tasks/thread-1/prompts", (route) => {
    initialPromptBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-created-retry",
        userMessageId: "message-created-retry",
        steered: false,
      },
    });
  });
  const sent = await routeTaskUploads(page);

  await page.goto("/tasks/new?cwd=src");
  const composer = page.locator("caffold-composer");
  const form = composer.locator('.task-new-form[data-task-form="create"]');
  const prompt = form.getByRole("textbox", { name: "New task prompt" });
  await composer.evaluate((element) => {
    element.dataset.instanceMarker = "stable";
  });
  await form.getByRole("button", { name: /Choose model/ }).click();
  await form.locator('[data-speed="priority"]').click();
  await prompt.fill("Retry this exact task");
  await pasteImage(prompt, "create-retry.png");
  await prompt.press("Enter");

  await expect.poll(() => submittedBodies).toHaveLength(1);
  await expect(form).toHaveAttribute("aria-busy", "true");
  await expect(prompt).toBeDisabled();
  await expect(form.getByRole("button", { name: "Start task" })).toBeDisabled();
  await form.getByRole("button", { name: "Start task" }).click({ force: true });
  expect(submittedBodies).toHaveLength(1);

  releaseFirstRequest();
  await expect(form).toContainText("Create request rejected");
  await expect(composer).toHaveAttribute("data-instance-marker", "stable");
  await expect(prompt).toHaveValue("Retry this exact task");
  await expect(prompt).toBeFocused();
  await expect(form.locator(".task-composer-attachment")).toHaveCount(1);
  await expect(form.locator('input[name="speed"]')).toHaveValue("priority");

  await prompt.press("Enter");
  await expect.poll(() => submittedBodies).toHaveLength(2);
  expect(submittedBodies[1]).toMatchObject({
    cwd: "src",
    speed: "priority",
    titleSource: "Retry this exact task",
  });
  expect(submittedBodies[1]).not.toHaveProperty("images");
  await expect(page).toHaveURL("/tasks/thread-1");
  await expect.poll(() => initialPromptBody).not.toBeNull();
  // Creation carries no file; the created Task receives it through its own
  // upload, before the ordinary prompt names it.
  expect(sent.uploads.map(({ taskId, name }) => ({ taskId, name }))).toEqual([
    { taskId: "thread-1", name: "create-retry.png" },
  ]);
  expect(initialPromptBody).toMatchObject({
    prompt: withAttachedFiles("Retry this exact task", [sent.uploads[0].path]),
    imagePaths: [sent.uploads[0].path],
    speed: "priority",
    activeTurnId: null,
  });
  expect(adoptedDetailReads).toBe(0);
});

test("an existing Task changes approval mode before the follow-up prompt", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const detail = {
    ...taskDetailFixture(),
    permissionMode: "askForApproval",
  };
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );
  let submittedBody = null;
  await page.route("**/api/tasks/thread-1/prompts", (route) => {
    submittedBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-2",
        userMessageId: "message-permission-1",
        steered: false,
      },
    });
  });

  const changes = await acceptTaskSetting(page, detail);
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const picker = form.getByRole("button", { name: "Choose approval mode" });
  await expect(picker).toContainText("Ask approval");
  await picker.click();
  await form.getByRole("button", { name: /^Approve for me/ }).click();
  await expect(picker).toContainText("Auto review");
  expect(changes).toEqual([{
    change: { permissionMode: "approveForMe" },
  }]);
  expect(submittedBody).toBeNull();

  await form.getByRole("textbox", { name: "Follow-up prompt" }).fill("Continue the task");
  await form.getByRole("textbox", { name: "Follow-up prompt" }).press("Enter");

  await expect.poll(() => submittedBody).not.toBeNull();
  expect(submittedBody).toMatchObject({
    prompt: "Continue the task",
    expected: { permissionMode: "approveForMe" },
    permissionMode: "approveForMe",
  });
});

test("a new Task can still choose Grok approval mode before creation", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await installGrokAgent(page);
  const created = await captureTaskCreation(page);

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const picker = form.getByRole("button", { name: "Choose approval mode" });
  await expect(picker).toBeEnabled();
  await expect(picker).toContainText("Ask first");
  await picker.click();
  await form.getByRole("button", { name: /^Grok decides/ }).click();
  await expect(form.locator('input[name="permissionMode"]')).toHaveValue(
    "autoMode",
  );
  await form.getByRole("textbox", { name: "New task prompt" }).fill(
    "Inspect the Grok session",
  );
  await form.getByRole("textbox", { name: "New task prompt" }).press("Enter");

  await expect.poll(() => created.body).not.toBeNull();
  expect(created.body).toMatchObject({ permissionMode: "autoMode" });
});

test("a Grok follow-up cannot change approval mode once the conversation exists", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await installGrokAgent(page);
  const detail = grokTaskDetail();
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const picker = form.getByRole("button", { name: "Choose approval mode" });
  await expect(picker).toContainText("Ask first");
  await expect(picker).toBeDisabled();
  await expect(picker).toHaveAttribute("title", GROK_PERMISSION_FIXED);
  await expect(form.getByRole("menu", { name: "Approval modes" })).toBeHidden();

  const modelPicker = form.getByRole("button", { name: /Choose model/ });
  await expect(modelPicker).toBeEnabled();
  await modelPicker.click();
  await expect(
    form.getByRole("menu", { name: /Model.*options/ }),
  ).toBeVisible();
});

test("a Grok follow-up still submits the current approval mode", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await installGrokAgent(page);
  const detail = grokTaskDetail();
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );
  let submittedBody = null;
  await page.route("**/api/tasks/thread-1/prompts", (route) => {
    submittedBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-2",
        userMessageId: "message-permission-grok",
        steered: false,
      },
    });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const picker = form.getByRole("button", { name: "Choose approval mode" });
  await expect(picker).toBeDisabled();
  await form.getByRole("textbox", { name: "Follow-up prompt" }).fill(
    "Continue the Grok task",
  );
  await form.getByRole("textbox", { name: "Follow-up prompt" }).press("Enter");

  await expect.poll(() => submittedBody).not.toBeNull();
  expect(submittedBody).toMatchObject({
    prompt: "Continue the Grok task",
    permissionMode: "ask",
  });
});

test("a Claude follow-up can still change approval mode between turns", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await installClaudeAgent(page);
  const detail = {
    ...taskDetailFixture(),
    provider: "claude",
    model: "sonnet",
    reasoningEffort: "high",
    permissionMode: "auto",
  };
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );
  let submittedBody = null;
  await page.route("**/api/tasks/thread-1/prompts", (route) => {
    submittedBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-2",
        userMessageId: "message-permission-claude",
        steered: false,
      },
    });
  });

  await acceptTaskSetting(page, detail);
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const picker = form.getByRole("button", { name: "Choose approval mode" });
  await expect(picker).toBeEnabled();
  await expect(picker).toContainText("Automatic");
  await picker.click();
  await form.getByRole("button", { name: /^Ask each time/ }).click();
  await expect(picker).toContainText("Ask each time");
  await form.getByRole("textbox", { name: "Follow-up prompt" }).fill(
    "Continue the Claude task",
  );
  await form.getByRole("textbox", { name: "Follow-up prompt" }).press("Enter");

  await expect.poll(() => submittedBody).not.toBeNull();
  expect(submittedBody).toMatchObject({
    prompt: "Continue the Claude task",
    permissionMode: "default",
  });
});

test("an incompatible model leaves the Task's approval mode and model intact", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await installClaudeAgent(page);
  const detail = { ...SENT_MODEL_DETAIL, permissionMode: "auto" };
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  const changes = [];
  await page.route("**/api/tasks/thread-1/settings", (route) => {
    changes.push(route.request().postDataJSON().change);
    return route.fulfill({
      status: 400,
      json: { error: { code: "invalid_setting", message: "Choose a compatible mode first." } },
    });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  await form.getByRole("button", { name: /Choose model/ }).click();
  await form.locator('.task-model-popover [data-model="haiku"]').click();
  await expect(form).toContainText("Choose a compatible mode first.");
  await expect(form.locator(".task-model-name")).toHaveText("Sonnet");
  await expect(form.getByRole("button", { name: "Choose approval mode" })).toContainText("Automatic");
  expect(changes).toEqual([{ model: "haiku" }]);
});

test("a follow-up waits for the chosen model's mode list before it is sent", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const asked = Promise.withResolvers();
  const answered = Promise.withResolvers();
  await installClaudeAgent(page, async (model, route) => {
    if (model === "haiku") {
      asked.resolve();
      await answered.promise;
    }
    return route.fulfill({ json: claudePermissions(model) });
  });
  const detail = {
    ...taskDetailFixture(),
    provider: "claude",
    model: "sonnet",
    reasoningEffort: "high",
    permissionMode: "default",
  };
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );
  let submittedBody = null;
  await page.route("**/api/tasks/thread-1/prompts", (route) => {
    submittedBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-2",
        userMessageId: "message-permission-held",
        steered: false,
      },
    });
  });

  await acceptTaskSetting(page, detail);
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  const send = form.getByRole("button", { name: "Send prompt" });
  await prompt.fill("Continue the task");
  await expect(send).toBeEnabled();
  await expect(
    form.getByRole("button", { name: "Choose approval mode" }),
  ).toContainText("Ask each time");

  await form.getByRole("button", { name: /Choose model/ }).click();
  await form.locator('.task-model-popover [data-model="haiku"]').click();
  await asked.promise;
  await expect(send).toBeDisabled();
  await prompt.press("Enter");
  expect(await composerSubmission(form)).toEqual({
    pending: false,
    draft: "Continue the task",
  });

  answered.resolve();
  await expect(send).toBeEnabled();
  await prompt.press("Enter");

  await expect.poll(() => submittedBody).not.toBeNull();
  expect(submittedBody).toMatchObject({
    model: "haiku",
    permissionMode: "default",
  });
});

test("a New Task picker detached while its mode list is on its way asks for it again when it returns", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const held = [];
  await installAgentCatalog(page, {
    answer: async ({ provider, modes, route }) => {
      if (provider === "grok") {
        const release = Promise.withResolvers();
        held.push(release);
        await release.promise;
      }
      return route.fulfill({ json: modes });
    },
  });
  const created = await captureTaskCreation(page);

  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const permissionButton = form.getByRole("button", { name: "Choose approval mode" });
  const start = form.getByRole("button", { name: "Start task" });
  const prompt = form.getByRole("textbox", { name: "New task prompt" });
  await expect(permissionButton).toContainText("Auto review");
  await prompt.fill("Inspect with Grok");

  await form.getByRole("button", { name: /Choose model/ }).click();
  await form.locator('[data-turn-options-action="browse-provider"][data-provider="grok"]').click();
  await form.locator('.task-model-popover [data-model="grok-4.6"]').click();
  await expect.poll(() => held.length).toBe(1);
  await page.keyboard.press("Escape");

  await page.locator("caffold-tasks-page").evaluate((element) => {
    const parent = element.parentNode;
    const nextSibling = element.nextSibling;
    element.remove();
    parent.insertBefore(element, nextSibling);
  });
  await expect.poll(() => held.length).toBe(2);

  held[0].resolve();
  await expect(start).toBeDisabled();
  await prompt.press("Enter");
  expect(await composerSubmission(form)).toEqual({
    pending: false,
    draft: "Inspect with Grok",
  });

  held[1].resolve();
  await expect(permissionButton).toContainText("Ask first");
  await expect(start).toBeEnabled();
  await prompt.press("Enter");

  await expect.poll(() => created.body).not.toBeNull();
  expect(created.body).toMatchObject({
    provider: "grok",
    model: "grok-4.6",
    permissionMode: "ask",
  });
});

test("send button does not return focus to the prompt after submission", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture();
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );
  let acceptPrompt;
  const promptAccepted = new Promise((resolve) => {
    acceptPrompt = resolve;
  });
  let releasePrompt;
  await page.route("**/api/tasks/thread-1/prompts", async (route) => {
    acceptPrompt();
    await new Promise((resolve) => {
      releasePrompt = resolve;
    });
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-2",
        userMessageId: "message-permission-3",
        steered: false,
      },
    });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator(
    'caffold-task-detail:not([hidden]) caffold-composer:not([hidden]) .task-follow-up-form[data-task-form="follow-up"]',
  );
  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  await prompt.fill("Continue without reopening the keyboard");
  await form.getByRole("button", { name: "Send prompt" }).click();
  await promptAccepted;
  await expect(prompt).not.toBeFocused();

  releasePrompt();
  await expect(form).toHaveAttribute("aria-busy", "false");
  await expect(prompt).not.toBeFocused();
});

test("Enter submission releases editing ownership while the request is pending", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture();
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );
  let acceptPrompt;
  const promptAccepted = new Promise((resolve) => {
    acceptPrompt = resolve;
  });
  let releasePrompt;
  await page.route("**/api/tasks/thread-1/prompts", async (route) => {
    acceptPrompt();
    await new Promise((resolve) => {
      releasePrompt = resolve;
    });
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-2",
        userMessageId: "message-permission-4",
        steered: false,
      },
    });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator(
    'caffold-task-detail:not([hidden]) caffold-composer:not([hidden]) .task-follow-up-form[data-task-form="follow-up"]',
  );
  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  await prompt.fill("Submit and use another keyboard action");
  await prompt.press("Enter");
  await promptAccepted;

  await expect(prompt).not.toBeFocused();
  await page.keyboard.press("f");
  await expect(actionHintDialog(page)).toBeVisible();
  await page.keyboard.press("Escape");

  releasePrompt();
  await expect(form).toHaveAttribute("aria-busy", "false");
  await expect(prompt).not.toBeFocused();
});

test("keeps an idle follow-up composer compact, as a bar along a portrait phone's bottom edge", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture();
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator(
    'caffold-task-detail:not([hidden]) caffold-composer:not([hidden]) .task-follow-up-form[data-task-form="follow-up"]',
  );
  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  const send = form.getByRole("button", { name: "Send prompt" });
  await expect(form).toBeVisible();
  await expect
    .poll(() =>
      form.evaluate((element) => {
        const turnOptions = element.querySelector("caffold-turn-options");
        return Boolean(
          turnOptions?.isConnected && turnOptions.readyForSubmission(),
        );
      }),
    )
    .toBe(true);

  const metrics = async () =>
    form.evaluate((element, conversation) => {
      const panel = element.querySelector(".task-composer-panel");
      const textarea = element.querySelector("textarea[name='prompt']");
      const sendButton = element.querySelector(".task-primary-action-button");
      const turnOptions = element.querySelector("caffold-turn-options").shadowRoot;
      const modelPicker = turnOptions.querySelector("caffold-model-picker").shadowRoot;
      const permissionPicker = turnOptions.querySelector("caffold-permission-picker").shadowRoot;
      const modelButton = modelPicker.querySelector(".task-model-button");
      const modelName = modelPicker.querySelector(".task-model-name");
      const permissionButton = permissionPicker.querySelector(".task-permission-button");
      const permissionIcon = permissionButton.querySelector(".task-permission-icon");
      const permissionLabel = permissionButton.querySelector(".task-permission-label");
      const voiceButton = element.querySelector(".task-voice-button");
      // The App Shell draws the alert and the workspace in its own root.
      const shell = document.querySelector("caffold-app-shell");
      const buildAlert = shell.shadowRoot.querySelector("caffold-build-mismatch-alert");
      const workspace = shell.shadowRoot.querySelector("caffold-task-workspace");
      const rootStyle = getComputedStyle(document.documentElement);
      const formStyle = getComputedStyle(element);
      const panelStyle = getComputedStyle(panel);
      const conversationStyle = getComputedStyle(conversation);
      const sendStyle = getComputedStyle(sendButton, "::before");
      const panelRect = panel.getBoundingClientRect();
      const textareaRect = textarea.getBoundingClientRect();
      const modelButtonRect = modelButton.getBoundingClientRect();
      const permissionButtonRect = permissionButton.getBoundingClientRect();
      const shellRect = shell.getBoundingClientRect();
      const workspaceRect = workspace.getBoundingClientRect();

      return {
        borderTopWidth: formStyle.borderTopWidth,
        panelHeight: panelRect.height,
        panelPaddingBottom: Number.parseFloat(panelStyle.paddingBottom),
        panelLeft: panelRect.left,
        panelRight: panelRect.right,
        panelBottom: panelRect.bottom,
        panelBorders: [
          panelStyle.borderTopWidth,
          panelStyle.borderRightWidth,
          panelStyle.borderBottomWidth,
          panelStyle.borderLeftWidth,
        ],
        panelRadii: [
          panelStyle.borderTopLeftRadius,
          panelStyle.borderTopRightRadius,
          panelStyle.borderBottomRightRadius,
          panelStyle.borderBottomLeftRadius,
        ],
        textareaLeft: textareaRect.left,
        textareaRight: textareaRect.right,
        textareaHeight: textareaRect.height,
        modelLabel: modelButton.innerText.replace(/\s+/g, " ").trim(),
        modelNameClipped: modelName.scrollWidth > modelName.clientWidth + 1,
        chipGap: permissionButtonRect.left - modelButtonRect.right,
        permissionSize: [permissionButtonRect.width, permissionButtonRect.height],
        voiceSize: [
          voiceButton.getBoundingClientRect().width,
          voiceButton.getBoundingClientRect().height,
        ],
        permissionShows: getComputedStyle(permissionIcon).display === "none"
          ? permissionLabel.textContent
          : "shield",
        viewportWidth: window.innerWidth,
        rootFontSize: Number.parseFloat(rootStyle.fontSize),
        conversationPaddingLeft: Number.parseFloat(
          conversationStyle.paddingLeft,
        ),
        // A phone's edge line, where the workspace's Back draws its icon.
        edgeLine: workspace.shadowRoot
          .querySelector(".task-workspace-back svg")
          ?.getBoundingClientRect().left,
        sendDisabled: sendButton.disabled,
        sendBackground: sendStyle.backgroundColor,
        buildAlertHidden: buildAlert.hidden,
        shellBottom: shellRect.bottom,
        workspaceBottom: workspaceRect.bottom,
      };
    }, await page.locator(".task-conversation-scroll").elementHandle());

  await expect(form.locator(".task-permission-button svg.task-permission-icon")).toHaveCount(1);
  const idle = await metrics();
  expect(idle).toEqual(
    expect.objectContaining({
      borderTopWidth: "0px",
      sendDisabled: true,
      buildAlertHidden: true,
    }),
  );
  // A phone's bar holds the bottom space below its controls.
  expect(idle.panelHeight - idle.panelPaddingBottom).toBeLessThanOrEqual(96);
  expect(idle.modelLabel).toBe("Test · medium");
  expect(idle.modelNameClipped).toBe(false);
  expect(idle.chipGap).toBeGreaterThanOrEqual(0);
  expect(idle.chipGap).toBeLessThanOrEqual(8);
  expect(idle.panelBottom).toBeLessThanOrEqual(idle.workspaceBottom);
  expect(idle.workspaceBottom).toBeLessThanOrEqual(idle.shellBottom);
  if (testInfo.project.name === "phone") {
    // Only the shield, in a circle the microphone's size.
    expect(idle.permissionShows).toBe("shield");
    expect(idle.permissionSize).toEqual(idle.voiceSize);
    expect(idle.permissionSize[0]).toBe(idle.permissionSize[1]);
  } else {
    expect(idle.permissionShows).toBe("Auto review");
  }
  if (testInfo.project.name === "phone") {
    expect(idle.conversationPaddingLeft).toBeCloseTo(idle.edgeLine, 1);
    expect(idle.panelLeft).toBe(0);
    expect(idle.panelRight).toBe(idle.viewportWidth);
    expect(idle.panelBottom).toBeCloseTo(idle.workspaceBottom, 1);
    expect(idle.panelBorders).toEqual(["1px", "0px", "0px", "0px"]);
    expect(idle.panelRadii).toEqual(["0px", "0px", "0px", "0px"]);
    expect(idle.textareaLeft).toBeCloseTo(idle.conversationPaddingLeft, 1);
    expect(idle.viewportWidth - idle.textareaRight).toBeCloseTo(
      idle.conversationPaddingLeft,
      1,
    );
  } else {
    expect(idle.panelBorders).toEqual(["1px", "1px", "1px", "1px"]);
    expect(idle.panelRadii).toEqual(["14px", "14px", "14px", "14px"]);
  }
  await captureReviewScreenshot(
    page,
    testInfo,
    "tasks-follow-up-composer-compact",
  );

  await prompt.fill("One\nTwo\nThree\nFour\nFive");
  const expanded = await metrics();
  await expect(send).toBeEnabled();
  expect(expanded.panelHeight).toBeGreaterThan(idle.panelHeight + 60);
  expect(expanded.textareaHeight).toBeGreaterThan(idle.textareaHeight + 60);
  expect(expanded.sendBackground).not.toBe(idle.sendBackground);

  await prompt.fill("");
  const reset = await metrics();
  await expect(send).toBeDisabled();
  expect(reset.panelHeight).toBeLessThanOrEqual(idle.panelHeight + 1);
  expect(reset.sendBackground).toBe(idle.sendBackground);
});

test("shows a mode that gives up a protection as a danger-colored shield that opens the modes", { tag: "@phone" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const detail = { ...taskDetailFixture(), permissionMode: "fullAccess" };
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator(
    'caffold-task-detail:not([hidden]) caffold-composer:not([hidden]) .task-follow-up-form[data-task-form="follow-up"]',
  );
  const permission = form.locator(".task-permission-button");
  const shield = permission.locator("svg.task-permission-icon");
  await expect(permission).toHaveClass(/is-dangerous/);
  await expect(shield).toBeVisible();
  await expect(permission.locator(".task-permission-label")).toBeHidden();
  const colors = await shield.evaluate((icon) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--danger)";
    document.body.append(probe);
    const danger = getComputedStyle(probe).color;
    probe.remove();
    return { shield: getComputedStyle(icon).color, danger };
  });
  expect(colors.shield).toBe(colors.danger);

  await permission.click();

  const modes = form.locator(".task-permission-popover");
  await expect(modes).toBeVisible();
  await expect(modes.getByText("Full access")).toBeVisible();
});

test("managed tasks restore their last applied model, reasoning, and speed", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture({
    model: "gpt-test",
    reasoningEffort: "xhigh",
    speed: "priority",
  });
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );
  let submittedBody = null;
  await page.route("**/api/tasks/thread-1/prompts", (route) => {
    submittedBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-2",
        userMessageId: "message-permission-4",
        steered: false,
      },
    });
  });

  await acceptTaskSetting(page, detail);
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const picker = form.getByRole("button", {
    name: /Choose model/,
  });
  await expect(picker.locator(".task-model-name")).toHaveText("Test");
  await expect(picker.locator(".task-model-effort")).toContainText("xhigh");
  await expect(picker.locator(".task-model-speed")).toHaveAttribute(
    "title",
    "Fast",
  );

  await page.reload();
  await emitTaskDetailBootstrap(page, detail);
  await expect(picker.locator(".task-model-name")).toHaveText("Test");
  await expect(picker.locator(".task-model-effort")).toContainText("xhigh");
  await expect(form.locator('input[name="speed"]')).toHaveValue("priority");

  await picker.click();
  await form.locator('[data-speed="default"]').click();
  await expect(form.locator('input[name="speed"]')).toHaveValue("default");
  await form.getByRole("textbox", { name: "Follow-up prompt" }).fill("Continue");
  await form.getByRole("textbox", { name: "Follow-up prompt" }).press("Enter");

  await expect.poll(() => submittedBody).not.toBeNull();
  expect(submittedBody).toMatchObject({
    model: "gpt-test",
    effort: "xhigh",
    speed: "default",
  });
  await expect(form.locator('input[name="speed"]')).toHaveValue("default");

  const normalizedDetail = taskDetailFixture({
    model: "gpt-test",
    reasoningEffort: "xhigh",
    speed: "default",
  });
  normalizedDetail.revision = 3;
  normalizedDetail.events = [
    {
      id: "event-normal-follow-up",
      taskId: "thread-1",
      type: "user_message",
      summary: "User prompt",
      payload: { turnId: "turn-2", text: "Continue" },
      position: { anchorMs: 3, index: 0 },
    },
  ];
  await page.evaluate((detail) => {
    window.__taskDetailSource.emit("task-sync", {
      taskId: detail.taskId,
      revision: detail.revision,
      detail,
      reason: "canonical-refresh",
    });
  }, normalizedDetail);
  await expect(form.locator('input[name="speed"]')).toHaveValue("default");
});

// The saved selection switches from Sonnet to Haiku at revision 2.
// The following prompt is accepted at revision 3.
const SENT_MODEL_DETAIL = {
  ...taskDetailFixture(),
  provider: "claude",
  model: "sonnet",
  reasoningEffort: "high",
  permissionMode: "default",
};

// The test controls when the prompt response names its message.
async function routeSentModelTask(page) {
  await acceptTaskSetting(page, { ...SENT_MODEL_DETAIL });
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: SENT_MODEL_DETAIL }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );
  const submitted = [];
  let releasePrompt;
  const promptGate = new Promise((resolve) => {
    releasePrompt = resolve;
  });
  await page.route("**/api/tasks/thread-1/prompts", async (route) => {
    submitted.push(route.request().postDataJSON());
    await promptGate;
    await route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-2",
        userMessageId: "message-sent-model",
        steered: false,
        revision: 3,
      },
    });
  });
  return { submitted, releasePrompt };
}

function emitSentModelPrompt(page, message = {
  id: "event-sent-model-prompt",
  itemId: "message-sent-model",
  revision: 3,
  eventRevision: 2,
  index: 0,
}) {
  return page.evaluate(
    ({ taskId, id, itemId, revision, eventRevision, index }) => {
      window.__caffoldTaskSse.source(taskId).emit("task-event", {
        taskId,
        revision,
        eventRevision,
        event: {
          id,
          taskId,
          type: "user_message",
          summary: "User prompt",
          payload: { turnId: "turn-2", itemId, text: "Continue" },
          position: { anchorMs: 3, index },
        },
      });
    },
    { taskId: SENT_MODEL_DETAIL.taskId, ...message },
  );
}

function emitSentModelState(page, revision, model) {
  return page.evaluate(
    (state) => {
      window.__caffoldTaskSse.source(state.taskId).emit("task-state", state);
    },
    {
      taskId: SENT_MODEL_DETAIL.taskId,
      revision,
      task: SENT_MODEL_DETAIL.task,
      provider: "claude",
      permissionMode: model === "sonnet" ? "auto" : "default",
      model,
      reasoningEffort: model === "sonnet" ? "high" : null,
      speed: "default",
      context: null,
    },
  );
}

test("a follow-up keeps the model it was sent with until the Task's settings catch up", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await installClaudeAgent(page);
  const { submitted, releasePrompt } = await routeSentModelTask(page);

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, SENT_MODEL_DETAIL);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const modelPicker = form.getByRole("button", { name: /Choose model/ });
  const modelName = modelPicker.locator(".task-model-name");
  await expect(modelName).toHaveText("Sonnet");
  await modelPicker.click();
  await form.locator('.task-model-popover [data-model="haiku"]').click();
  await expect(modelName).toHaveText("Haiku");
  // A turn is sent only under a mode from Haiku's own list.
  await expect(
    form.getByRole("button", { name: "Choose approval mode" }),
  ).toContainText("Ask each time");

  // Every name the closed control shows from here on, once per task, so a
  // name shown between two deliveries is caught as well as the last one.
  await modelPicker.evaluate((button) => {
    window.__shownModelNames = [];
    new MutationObserver(() => {
      window.__shownModelNames.push(
        button.querySelector(".task-model-name")?.textContent ?? "",
      );
    }).observe(button, { subtree: true, childList: true, characterData: true });
  });

  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  await prompt.fill("Continue");
  await prompt.press("Enter");
  await expect.poll(() => submitted.length).toBe(1);
  expect(submitted[0]).toMatchObject({ model: "haiku" });

  await emitSentModelPrompt(page);
  await expect(page.locator("caffold-user-message").filter({ hasText: "Continue" })).toContainText("Sending");
  releasePrompt();
  await expect(page.locator('[data-event-id="event-sent-model-prompt"]')).toBeVisible();
  await expect(form).toHaveAttribute("aria-busy", "false");
  expect(await page.evaluate(() => window.__shownModelNames)).not.toContain(
    "Sonnet",
  );
  await expect(modelPicker).toBeDisabled();

  await emitSentModelState(page, 1, "sonnet");
  await emitSentModelState(page, 3, "haiku");
  await expect(modelPicker).toBeEnabled();
  await expect(modelName).toHaveText("Haiku");
  expect(await page.evaluate(() => window.__shownModelNames)).not.toContain(
    "Sonnet",
  );

  // Caught up, the control follows the Task's settings again.
  await emitSentModelState(page, 4, "sonnet");
  await expect(modelName).toHaveText("Sonnet");
});

test("newer Task settings apply even before the follow-up message arrives", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await installClaudeAgent(page);
  const { submitted, releasePrompt } = await routeSentModelTask(page);

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, SENT_MODEL_DETAIL);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const picker = form.getByRole("button", { name: /Choose model/ });
  const name = picker.locator(".task-model-name");
  await picker.click();
  await form.locator('.task-model-popover [data-model="haiku"]').click();
  await expect(picker.locator(".task-model-name")).toHaveText("Haiku");
  await expect(
    form.getByRole("button", { name: "Choose approval mode" }),
  ).toContainText("Ask each time");

  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  await prompt.fill("Continue");
  await prompt.press("Enter");
  await expect.poll(() => submitted.length).toBe(1);
  releasePrompt();
  await expect(form).toHaveAttribute("aria-busy", "false");

  // A newer setting is authoritative even before the message arrives.
  await emitSentModelState(page, 4, "sonnet");
  const detail = page.locator("caffold-task-detail");
  await expect.poll(
    () => detail.evaluate((owner) => owner.currentDetail()?.revision),
  ).toBe(4);
  await expect(name).toHaveText("Sonnet");

  await emitSentModelPrompt(page);
  await expect(
    page.locator('[data-event-id="event-sent-model-prompt"]'),
  ).toBeVisible();
  await expect(name).toHaveText("Sonnet");
  await expect(picker).toBeEnabled();
});

test("a steer replacing an accepted prompt keeps the chosen model as both messages arrive", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await installClaudeAgent(page);
  const { submitted, releasePrompt } = await routeSentModelTask(page);

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, SENT_MODEL_DETAIL);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const picker = form.getByRole("button", { name: /Choose model/ });
  await picker.click();
  await form.locator('.task-model-popover [data-model="haiku"]').click();
  await expect(picker.locator(".task-model-name")).toHaveText("Haiku");
  await expect(
    form.getByRole("button", { name: "Choose approval mode" }),
  ).toContainText("Ask each time");

  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  await prompt.fill("Continue");
  await prompt.press("Enter");
  await expect.poll(() => submitted.length).toBe(1);
  releasePrompt();
  await expect(form).toHaveAttribute("aria-busy", "false");

  // The agent accepts the same words again, this time into its running turn.
  await page.route(
    "**/api/tasks/thread-1/prompts",
    (route) => route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-2",
        userMessageId: "message-steer",
        steered: true,
        revision: 4,
      },
    }),
    { times: 1 },
  );
  await prompt.fill("Continue");
  const steerResponse = page.waitForResponse("**/api/tasks/thread-1/prompts");
  await prompt.press("Enter");
  await steerResponse;
  await expect(form).toHaveAttribute("aria-busy", "false");

  await emitSentModelPrompt(page);
  await expect(
    page.locator('[data-event-id="event-sent-model-prompt"]'),
  ).toBeVisible();
  await expect(picker).toBeEnabled();

  await emitSentModelPrompt(page, {
    id: "event-steer",
    itemId: "message-steer",
    revision: 4,
    eventRevision: 3,
    index: 1,
  });
  await expect(page.locator('[data-event-id="event-steer"]')).toBeVisible();
  await expect(page.locator("caffold-user-message").filter({ hasText: "Continue" })).toHaveCount(2);
  await expect(picker).toBeEnabled();
  await expect(picker.locator(".task-model-name")).toHaveText("Haiku");
});

test("a Task read again after a reconnect lets the sent model go", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  await installClaudeAgent(page);
  const { submitted, releasePrompt } = await routeSentModelTask(page);

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, SENT_MODEL_DETAIL);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const modelPicker = form.getByRole("button", { name: /Choose model/ });
  const modelName = modelPicker.locator(".task-model-name");
  await expect(modelName).toHaveText("Sonnet");
  await modelPicker.click();
  await form.locator('.task-model-popover [data-model="haiku"]').click();
  await expect(modelName).toHaveText("Haiku");
  await expect(
    form.getByRole("button", { name: "Choose approval mode" }),
  ).toContainText("Ask each time");

  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  await prompt.fill("Continue");
  await prompt.press("Enter");
  await expect.poll(() => submitted.length).toBe(1);

  await emitSentModelPrompt(page);
  await expect(page.locator("caffold-user-message").filter({ hasText: "Continue" })).toContainText("Sending");
  releasePrompt();
  await expect(page.locator('[data-event-id="event-sent-model-prompt"]')).toBeVisible();
  await expect(form).toHaveAttribute("aria-busy", "false");
  await expect(modelPicker).toBeDisabled();

  // A reconnect reads the Task from the start. Session revisions start again
  // with the server, so that read is the Task's settings whatever revision it
  // carries.
  await page.evaluate((taskId) => {
    window.__caffoldTaskSse.source(taskId).emitError();
  }, SENT_MODEL_DETAIL.taskId);
  await expect(
    page.locator('.app-foreground-recovery[data-recovery-state="reconnecting"]'),
  ).toContainText("Reconnecting to Caffold server");
  await emitTaskDetailBootstrap(page, {
    ...SENT_MODEL_DETAIL,
    model: "haiku",
    reasoningEffort: null,
    permissionMode: "default",
  });
  await expect(modelPicker).toBeEnabled();
  await expect(modelName).toHaveText("Haiku");

  await emitSentModelState(page, 2, "sonnet");
  await expect(modelName).toHaveText("Sonnet");
});

test("canonical task sync preserves an open follow-up model picker", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const initialDetail = taskDetailFixture({
    model: "gpt-test",
    reasoningEffort: "medium",
  });
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: initialDetail }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, initialDetail);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  await form
    .getByRole("button", { name: /Choose model/ })
    .click();
  const picker = form.getByRole("menu", {
    name: /Model.*options/,
  });
  await expect(picker).toBeVisible();

  const syncedDetail = {
    ...initialDetail,
    revision: 2,
    task: {
      ...initialDetail.task,
      preview: "Canonical refresh while choosing a model",
      updatedMs: 3,
      recencyMs: 3,
    },
  };
  await page.evaluate((detail) => {
    window.__taskDetailSource.emit("task-sync", {
      taskId: detail.taskId,
      revision: detail.revision,
      detail,
      reason: "canonical-refresh",
    });
  }, syncedDetail);

  await expect(picker).toBeVisible();
  await form.locator('[data-model="gpt-test"]').click();
  await expect(form.locator('input[name="model"]')).toHaveValue("gpt-test");
});

test("keeps a tall follow-up model menu inside the conversation pane", { tag: "@desktop" }, async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 360 });
  await installTaskApiFixture(page);
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: Array.from({ length: 12 }, (_, index) => ({
          provider: "codex",
          model: `gpt-test-${index}`,
          displayName: `GPT Test ${index}`,
          description: `Test model ${index} with enough detail to make the menu tall`,
          isDefault: index === 0,
          defaultEffort: "medium",
          efforts: ["medium", "xhigh"],
          speeds: [],
        })),
        unavailable: [],
      },
    }),
  );
  const detail = taskDetailFixture({
    model: "gpt-test-0",
    reasoningEffort: "medium",
  });
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({
      json: detail,
    }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );

  await page.goto("/tasks/thread-1");
  await emitTaskDetailBootstrap(page, detail);
  const conversationPane = page.locator(".task-conversation-pane");
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const modelButton = form.getByRole("button", {
    name: /Choose model/,
  });
  await modelButton.click();
  const popover = form.getByRole("menu", { name: /Model.*options/ });
  const [paneBox, buttonBox, popoverBox] = await Promise.all([
    conversationPane.boundingBox(),
    modelButton.boundingBox(),
    popover.boundingBox(),
  ]);
  expect(paneBox).not.toBeNull();
  expect(buttonBox).not.toBeNull();
  expect(popoverBox).not.toBeNull();
  expect(popoverBox.y).toBeGreaterThanOrEqual(Math.max(0, paneBox.y));
  expect(popoverBox.y + popoverBox.height).toBeLessThanOrEqual(
    buttonBox.y - 7,
  );
  expect(popoverBox.height).toBeGreaterThanOrEqual(120);

  await form.locator('[data-effort="medium"]').click();
  await expect(form.locator('input[name="effort"]')).toHaveValue("medium");
});

test("active turns lock the approval mode until the next turn", { tag: "@all-viewports" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture({ running: true });
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );
  let submittedBody = null;
  await page.route("**/api/tasks/thread-1/prompts", (route) => {
    submittedBody = route.request().postDataJSON();
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-1",
        userMessageId: "message-permission-5",
        steered: true,
      },
    });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);

  const summary = page.locator("caffold-task-detail-summary");
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const primaryAction = form.locator(".task-primary-action-button");
  await expect(summary.getByRole("button", { name: /Interrupt/ })).toHaveCount(0);
  const initialSummaryHeight = await summary.evaluate(
    (element) => element.getBoundingClientRect().height,
  );
  await expect(primaryAction).toHaveAttribute("data-primary-action", "stop");
  await expect(primaryAction).toBeEnabled();
  const picker = form.getByRole("button", { name: "Choose approval mode" });
  await expect(picker).toContainText("Auto review");
  await expect(picker).toBeDisabled();
  await expect(picker).toHaveAttribute(
    "title",
    "Approval mode can be changed after the active turn finishes.",
  );
  const modelPicker = form.getByRole("button", {
    name: /Choose model/,
  });
  await expect(modelPicker).toBeDisabled();
  await expect(modelPicker).toHaveAttribute(
    "title",
    "Model, reasoning, and speed can be changed after the active turn finishes.",
  );

  await form.getByRole("textbox", { name: "Follow-up prompt" }).fill("Steer this turn");
  await expect(primaryAction).toHaveAttribute("data-primary-action", "send");
  await expect
    .poll(() =>
      summary.evaluate((element) => element.getBoundingClientRect().height),
    )
    .toBe(initialSummaryHeight);
  await form.getByRole("textbox", { name: "Follow-up prompt" }).press("Enter");

  await expect.poll(() => submittedBody).not.toBeNull();
  expect(submittedBody).toMatchObject({
    prompt: "Steer this turn",
    activeTurnId: "turn-1",
  });
  expect(submittedBody).not.toHaveProperty("permissionMode");
  expect(submittedBody).not.toHaveProperty("model");
  expect(submittedBody).not.toHaveProperty("effort");
  expect(submittedBody).not.toHaveProperty("speed");
  await expect(primaryAction).toHaveAttribute("data-primary-action", "stop");
  await expect
    .poll(() =>
      summary.evaluate((element) => element.getBoundingClientRect().height),
    )
    .toBe(initialSummaryHeight);
});

test("steering an active turn preserves its existing work clock", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const startedMs = Date.now() - 65_000;
  const detail = taskDetailFixture({ running: true });
  detail.task.activeTurn.startedAtMs = startedMs;
  detail.events = [
    {
      id: "turn-1:started",
      taskId: "thread-1",
      type: "turn_started",
      summary: "Turn started",
      payload: { turnId: "turn-1" },
      position: { anchorMs: startedMs, index: 0 },
    },
  ];
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: ": ready\n\n",
    }),
  );
  let submittedBody = null;
  let acceptPrompt;
  const promptAccepted = new Promise((resolve) => {
    acceptPrompt = resolve;
  });
  let releasePrompt;
  await page.route("**/api/tasks/thread-1/prompts", async (route) => {
    submittedBody = route.request().postDataJSON();
    acceptPrompt();
    await new Promise((resolve) => {
      releasePrompt = resolve;
    });
    return route.fulfill({
      json: {
        taskId: "thread-1",
        turnId: "turn-1",
        userMessageId: "message-permission-6",
        steered: true,
      },
    });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const activeTurn = page.locator('.task-turn-active[data-turn-id="turn-1"]');
  await expect(activeTurn).toHaveAttribute(
    "data-active-turn-started-ms",
    `${startedMs}`,
  );

  const prompt = page.getByRole("textbox", { name: "Follow-up prompt" });
  await prompt.fill("Steer without resetting the clock");
  await prompt.press("Enter");
  await promptAccepted;

  expect(submittedBody).toMatchObject({
    prompt: "Steer without resetting the clock",
    activeTurnId: "turn-1",
  });
  await expect(activeTurn).toHaveAttribute(
    "data-active-turn-started-ms",
    `${startedMs}`,
  );

  releasePrompt();
  await expect(
    page.locator('.task-follow-up-form[data-task-form="follow-up"]'),
  ).toHaveAttribute("aria-busy", "false");
  await expect(activeTurn).toHaveAttribute(
    "data-active-turn-started-ms",
    `${startedMs}`,
  );
});
