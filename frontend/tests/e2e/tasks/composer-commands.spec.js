import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import {
  installTaskApiFixture,
  taskDetailFixture,
} from "../support/task-api-fixture.js";
import {
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

// As an agent lists them: its order, a description long enough to be cut,
// one command without arguments, and the longest name in the list.
const COMMANDS = [
  {
    name: "deep-research",
    description:
      "Deep research harness — fan-out web searches, fetch sources, adversarially verify claims, synthesize a cited report. Use this whenever the person asks for research across many sources and wants a report they can check line by line.",
    argumentHint: "<query>",
  },
  {
    name: "compact",
    description: "Free up context by summarizing the conversation so far",
    argumentHint: "<optional custom summarization instructions>",
  },
  {
    name: "context",
    description: "Show current context usage",
    argumentHint: null,
  },
  {
    name: "code-review",
    description: "Review the current diff or a PR for bugs and cleanups",
    argumentHint:
      "[low|medium|high|xhigh|max|ultra] [--fix] [--comment] [<pr#>|<branch>|<path>] [--max-findings <n>|all]",
  },
  {
    name: "anthropic-skills:google-workspace",
    description: "Create or change a Google Doc, Sheet or Slides file",
    argumentHint: null,
  },
];

test("offers the agent's commands while a prompt is a command name being typed", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { prompt, menu, status } = await openTask(page);

  await prompt.fill("/");

  await expect(menu).toBeVisible();
  await expect(names(menu)).toHaveText(
    COMMANDS.map((command) => `/${command.name}`),
  );
  await expect(menu.getByRole("listbox")).toHaveAccessibleName("Agent commands");
  await expect(prompt).toHaveAttribute("aria-autocomplete", "list");
  await expect(options(menu).first()).toHaveAttribute("aria-selected", "true");
  // The prompt keeps focus, so the status line says what is highlighted.
  await expect(status).toHaveText(
    `/deep-research, 1 of 5: ${COMMANDS[0].description}`,
  );
  await captureReviewScreenshot(page, testInfo, "tasks-composer-commands-menu");

  // A press on the menu's edge, between options, leaves the caret in the prompt.
  await menu.click({ position: { x: 3, y: 3 } });
  await expect(prompt).toBeFocused();
  await expect(menu).toBeVisible();

  // Names that start with what is typed come first, then names that hold it.
  await prompt.fill("/c");
  await expect(names(menu)).toHaveText([
    "/compact",
    "/context",
    "/code-review",
    "/deep-research",
    "/anthropic-skills:google-workspace",
  ]);
  await prompt.fill("/re");
  await expect(names(menu)).toHaveText(["/deep-research", "/code-review"]);

  await prompt.fill("/zz");
  await expect(menu).toBeHidden();
  await prompt.fill("/compact ");
  await expect(menu).toBeHidden();
  await prompt.fill("explain /compact");
  await expect(menu).toBeHidden();
});

test("moves through the menu and chooses from the keyboard without sending", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { prompt, menu, status } = await openTask(page);
  const sent = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/prompts")) {
      sent.push(request.url());
    }
  });
  await prompt.fill("/co");

  await prompt.press("ArrowDown");
  await expect(options(menu).nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(status).toHaveText(
    "/context, 2 of 3: Show current context usage",
  );
  await prompt.press("ArrowUp");
  await prompt.press("ArrowUp");
  await expect(options(menu).last()).toHaveAttribute("aria-selected", "true");
  await prompt.press("ArrowDown");

  await prompt.press("Enter");
  await expect(prompt).toHaveValue("/compact ");
  await expect(prompt).toBeFocused();
  await expect(menu).toBeHidden();
  await expect(status).toHaveText("");

  await prompt.fill("/con");
  await prompt.press("Tab");
  await expect(prompt).toHaveValue("/context ");
  await expect(prompt).toBeFocused();

  await prompt.fill("/c");
  await expect(menu).toBeVisible();
  await prompt.press("Escape");
  await expect(menu).toBeHidden();
  await expect(prompt).toBeFocused();
  await prompt.pressSequentially("o");
  await expect(menu).toBeVisible();
  expect(sent).toEqual([]);
});

test("offers the menu again for a slash typed after Escape closed it", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { prompt, menu } = await openTask(page);
  await prompt.pressSequentially("/");
  await prompt.press("Escape");
  await expect(menu).toBeHidden();

  await prompt.press("Backspace");
  await prompt.pressSequentially("/");

  await expect(menu).toBeVisible();
});

test("leaves the key combinations to the prompt while the menu or hint is open", { tag: "@desktop" }, async ({
  page,
}) => {
  const { prompt, menu, hint } = await openTask(page);
  const navigator = page.locator(".task-workspace-master-pane");
  await expect(navigator).toBeVisible();

  await prompt.fill("/");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Meta+KeyB");
  await expect(navigator).toBeHidden();
  await expect(prompt).toBeFocused();

  await prompt.fill("/compact ");
  await expect(hint).toBeVisible();
  await page.keyboard.press("Meta+KeyB");
  await expect(navigator).toBeVisible();
  await expect(prompt).toBeFocused();
});

test("leaves the menu shut while the prompt field is not focused", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { prompt, menu } = await openTask(page);
  await prompt.fill("/");
  await expect(menu).toBeVisible();

  await prompt.blur();
  await expect(menu).toBeHidden();
  await prompt.focus();
  await expect(menu).toBeVisible();
});

test("chooses a command with a tap and keeps typing in the prompt", { tag: "@phone" }, async ({
  page,
}, testInfo) => {
  const { prompt, menu } = await openTask(page);
  await prompt.fill("/");
  await expect(menu).toBeVisible();
  await captureReviewScreenshot(page, testInfo, "tasks-composer-commands-menu");

  await options(menu).filter({ hasText: "/compact" }).tap();

  await expect(prompt).toHaveValue("/compact ");
  await expect(prompt).toBeFocused();
  await expect(menu).toBeHidden();
});

test("reads a prompt that starts with / in the code typeface at the same size", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { prompt } = await openTask(page);
  const plain = await typeface(prompt);

  await prompt.fill("/compact 한국어로 요약해 줘");
  const command = await typeface(prompt);
  expect(command.family).toBe(
    await prompt.evaluate((field) =>
      getComputedStyle(field).getPropertyValue("--font-code").trim(),
    ),
  );
  expect(command.family).not.toBe(plain.family);
  expect({ ...command, family: "" }).toEqual({ ...plain, family: "" });

  await prompt.fill("Explain /compact");
  expect(await typeface(prompt)).toEqual(plain);
});

test("shows the named command's arguments above the prompt, where they will be typed", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { prompt, menu, hint } = await openTask(page);
  await prompt.fill("/co");
  await prompt.press("Enter");

  await expect(hint).toBeVisible();
  await expect(hint).toHaveText(
    "/compact <optional custom summarization instructions>",
  );
  await expect(menu).toBeHidden();
  await prompt.pressSequentially("in Korean");
  await expect(hint).toBeVisible();

  const layout = await page.evaluate(
    ([field, line]) => {
      const fieldStyle = getComputedStyle(field);
      const lineStyle = getComputedStyle(line);
      const panel = field.closest(".task-composer-panel").getBoundingClientRect();
      return {
        textStart:
          field.getBoundingClientRect().left + Number.parseFloat(fieldStyle.paddingLeft),
        lineStart:
          line.getBoundingClientRect().left + Number.parseFloat(lineStyle.paddingLeft),
        clearOfPanel: panel.top - line.getBoundingClientRect().bottom,
        field: [fieldStyle.fontFamily, fieldStyle.fontSize, fieldStyle.lineHeight],
        line: [lineStyle.fontFamily, lineStyle.fontSize, lineStyle.lineHeight],
        border: lineStyle.borderTopWidth,
        shadow: lineStyle.boxShadow,
      };
    },
    [await prompt.elementHandle(), await hint.elementHandle()],
  );
  expect(layout.lineStart).toBeCloseTo(layout.textStart, 0);
  expect(layout.clearOfPanel).toBeGreaterThan(0);
  expect(layout.line).toEqual(layout.field);
  expect(layout).toEqual(
    expect.objectContaining({ border: "0px", shadow: "none" }),
  );
  await captureReviewScreenshot(page, testInfo, "tasks-composer-commands-hint");

  await prompt.fill("/compact");
  await expect(hint).toBeHidden();
  await prompt.fill("/context ");
  await expect(hint).toBeHidden();
});

test("stands the Current Plan strip above the hint, which takes a line of its own", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.route(/\/api\/current-plan(?:\?|$)/, (route) =>
    route.fulfill({
      json: currentPlanFor(new URL(route.request().url()).searchParams.get("path")),
    }),
  );
  const { form, prompt, hint } = await openTask(page);
  const panel = form.locator(".task-composer-panel");
  const strip = page.locator(
    "caffold-task-detail:not([hidden]) caffold-task-current-plan .task-current-plan-strip",
  );
  await expect(strip).toBeVisible();

  // The longest hint, which wraps on narrow screens.
  await prompt.fill("/code-review ");

  await expect(hint).toBeVisible();
  const [stripBox, hintBox, panelBox] = await Promise.all([
    strip.boundingBox(),
    hint.boundingBox(),
    panel.boundingBox(),
  ]);
  expect(stripBox.y + stripBox.height).toBeLessThanOrEqual(hintBox.y);
  expect(hintBox.y + hintBox.height).toBeLessThanOrEqual(panelBox.y);
  await captureReviewScreenshot(page, testInfo, "tasks-composer-commands-hint-plan");

  await prompt.fill("/code-review");
  await expect(hint).toBeHidden();
  await expect
    .poll(async () => {
      const [shownStrip, shownPanel] = await Promise.all([
        strip.boundingBox(),
        panel.boundingBox(),
      ]);
      return shownPanel.y - (shownStrip.y + shownStrip.height);
    })
    .toBeLessThan(panelBox.y - (stripBox.y + stripBox.height));
});

test("lets the hint go once the command is sent", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { prompt, hint } = await openTask(page);
  await prompt.fill("/compact keep the plan");
  await expect(hint).toBeVisible();

  await prompt.press("Enter");

  await expect(prompt).toHaveValue("");
  await expect(hint).toBeHidden();
});

test("lines the names up by the longest one and keeps each row's height as the highlight moves", { tag: "@desktop" }, async ({
  page,
}, testInfo) => {
  const { prompt, menu } = await openTask(page);
  await prompt.fill("/");
  await expect(menu).toBeVisible();
  const rows = () =>
    options(menu).evaluateAll((elements) =>
      elements.map((element) => {
        const [name, description] = element.children;
        const style = getComputedStyle(description);
        return {
          height: element.getBoundingClientRect().height,
          descriptionStart: description.getBoundingClientRect().left,
          nameWidth: name.getBoundingClientRect().width,
          descriptionLines: Math.round(
            description.getBoundingClientRect().height /
              Number.parseFloat(style.lineHeight),
          ),
        };
      }),
    );

  const before = await rows();
  expect(new Set(before.map((row) => row.descriptionStart)).size).toBe(1);
  expect(before[0].descriptionLines).toBe(2);
  const longest = await menu
    .locator(".task-command-sizer > span")
    .evaluateAll((spans) =>
      Math.max(
        ...spans.map((span) => {
          const text = document.createRange();
          text.selectNodeContents(span);
          return text.getBoundingClientRect().width;
        }),
      ),
    );
  expect(Math.min(...before.map((row) => row.nameWidth))).toBeGreaterThanOrEqual(
    longest - 0.5,
  );

  await prompt.press("ArrowDown");
  await prompt.press("ArrowDown");
  const after = await rows();
  expect(after.map((row) => row.height)).toEqual(before.map((row) => row.height));

  // Matching fewer names leaves the column where the longest one put it.
  await prompt.fill("/co");
  const filtered = await rows();
  expect(filtered[0].descriptionStart).toBe(before[0].descriptionStart);
  await captureReviewScreenshot(page, testInfo, "tasks-composer-commands-columns");
});

test("wraps a name longer than its column rather than cutting it", { tag: "@desktop" }, async ({
  page,
}) => {
  const long = { name: `${"very-long-command-name-".repeat(4)}end`, description: "Long", argumentHint: null };
  const { prompt, menu } = await openTask(page, [long, ...COMMANDS]);
  await prompt.fill("/very");

  const sizes = await menu.evaluate((element) => {
    const list = element.shadowRoot.querySelector(".task-command-list").getBoundingClientRect();
    const name = element.shadowRoot.querySelector(".task-command-name");
    return {
      share: name.getBoundingClientRect().width / list.width,
      lines: Math.round(
        name.getBoundingClientRect().height /
          Number.parseFloat(getComputedStyle(name).lineHeight),
      ),
      text: name.textContent,
    };
  });
  expect(sizes.share).toBeLessThanOrEqual(0.4);
  expect(sizes.lines).toBeGreaterThan(1);
  expect(sizes.text).toBe(`/${long.name}`);
});

test("puts each description under its name on a phone", { tag: "@phone" }, async ({
  page,
}) => {
  const { prompt, menu } = await openTask(page);
  await prompt.fill("/");
  await expect(menu).toBeVisible();

  const placement = await options(menu).first().evaluate((element) => {
    const [name, description] = [...element.children].map((child) =>
      child.getBoundingClientRect(),
    );
    return {
      below: description.top >= name.bottom - 0.5,
      sameStart: Math.abs(description.left - name.left) < 0.5,
    };
  });
  expect(placement).toEqual({ below: true, sameStart: true });
  const menuBox = await menu.boundingBox();
  const panelBox = await page
    .locator("caffold-task-detail:not([hidden]) caffold-task-composer:not([hidden]) .task-composer-panel")
    .boundingBox();
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(panelBox.y);
});

test("leaves / an ordinary character when the agent offers no commands", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { prompt, menu } = await openTask(page, []);
  const plain = await typeface(prompt);

  await prompt.fill("/");

  await expect(menu).toBeHidden();
  expect(await typeface(prompt)).toEqual(plain);
  await expect(prompt).not.toHaveAttribute("aria-autocomplete", /.*/);
});

test("takes the commands the agent reports later", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { detail, prompt, menu } = await openTask(page, []);
  await prompt.fill("/");
  await expect(menu).toBeHidden();

  await page.evaluate((next) => {
    window.__caffoldTaskSse.source(next.threadId).emit("task-state", next);
  }, {
    threadId: detail.threadId,
    revision: detail.revision + 1,
    task: detail.task,
    provider: detail.provider,
    permissionMode: detail.permissionMode ?? null,
    model: detail.model ?? null,
    reasoningEffort: detail.reasoningEffort ?? null,
    speed: detail.speed,
    context: null,
    commands: COMMANDS.slice(1, 3),
  });

  await expect(names(menu)).toHaveText(["/compact", "/context"]);
});

async function openTask(page, commands = COMMANDS) {
  await installTaskApiFixture(page);
  const detail = { ...taskDetailFixture(), commands };
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const composer = page.locator(
    "caffold-task-detail:not([hidden]) caffold-task-composer:not([hidden])",
  );
  const form = composer.locator('form[data-task-form="follow-up"]');
  await expect(form).toBeVisible();
  const prompt = form.locator("textarea");
  await prompt.focus();
  return {
    detail,
    form,
    prompt,
    menu: composer.locator("caffold-task-command-menu"),
    hint: composer.locator("caffold-task-command-hint"),
    status: composer.locator(".task-composer-command-status"),
  };
}

function options(menu) {
  return menu.getByRole("option");
}

function names(menu) {
  return menu.locator(".task-command-option .task-command-name");
}

function typeface(field) {
  return field.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      family: style.fontFamily,
      size: style.fontSize,
      lineHeight: style.lineHeight,
      height: element.getBoundingClientRect().height,
    };
  });
}

// A Current Plan the Task's folder holds, as the server reads it.
function currentPlanFor(cwd) {
  const current = `${cwd}/.caffold/plans/current`;
  return {
    status: "ready",
    watchPath: cwd,
    plan: {
      title: "Slash commands for Claude and Grok",
      completed: 3,
      total: 8,
      planDocument: { path: `${current}/PLAN.md`, name: "PLAN.md", size: 10, modifiedMs: 1 },
      checklistDocument: {
        path: `${current}/CHECKLIST.md`,
        name: "CHECKLIST.md",
        size: 10,
        modifiedMs: 1,
      },
    },
    problems: [],
  };
}
