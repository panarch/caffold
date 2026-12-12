import { expect, test } from "@playwright/test";
import {
  activateActionHint,
  enterActionHints,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { dialogFrame, waitForDialogMotion } from "../support/dialog-frame.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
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
  await installEventSourceMock(page, {
    registryKey: "__commandEventSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
});

test("keeps shell commands and paths left to right in an Arabic conversation", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  const threadId = "thread_command_component";
  const turnId = "turn_command_rtl";
  const now = 1_767_450_000_000;
  const task = activeTask(threadId, turnId, now);
  const cwd = "/tmp/مشروع";
  const script = `/bin/zsh -lc 'git status --short --branch ${"docs/long-directory/".repeat(12)}file.md | head -n 12'`;
  const detail = taskDetail(task, [
    turnEvent("event_turn_started", "turn_started", now, turnId, { status: "inProgress" }),
    commandEvent(now + 1_000, turnId, { command: script, cwd, status: "completed", durationMs: 900 }),
  ], 1);
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: detail }),
  );

  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(page, detail);
  const row = page.locator("caffold-task-command .task-command-summary");
  await expect(row).toHaveCSS("direction", "rtl");
  const label = row.locator("code");
  await expect(label).toHaveText(script);
  await expect(label).toHaveCSS("direction", "ltr");
  await expect(label).toHaveCSS("text-overflow", "ellipsis");
  expect(await label.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  await captureReviewScreenshot(page, testInfo, "arabic-command-summary");

  await row.locator("button").click();
  const fields = page.locator("caffold-task-command-dialog .task-command-dialog-details code");
  const command = fields.filter({ hasText: script });
  await expect(command).toBeVisible();
  await expect(command).toHaveCSS("direction", "ltr");
  const workingDirectory = fields.filter({ hasText: cwd });
  await expect(workingDirectory).toHaveCSS("direction", "ltr");
});

test("a running command is the row it ends as, so its ending moves nothing", { tag: ["@all-viewports", "@webkit"] }, async ({
  page,
}, testInfo) => {
  const threadId = "thread_command_component";
  const turnId = "turn_command_component";
  const now = 1_767_450_000_000;
  const task = activeTask(threadId, turnId, now);
  const started = turnEvent(
    "event_turn_started",
    "turn_started",
    now,
    turnId,
    { status: "inProgress" },
  );
  // A prompt long enough for the reader to follow the conversation's end.
  const prompt = turnEvent("event_prompt", "user_message", now + 500, turnId, {
    text: "Run the workspace tests and fix what fails.\n".repeat(40),
  });
  const commandStarted = commandEvent(now + 1_000, turnId, {
    status: "inProgress",
  });
  const events = [started, prompt, commandStarted];

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, events, 1) }),
  );

  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, events, 1));
  const command = page.locator(".task-command > caffold-task-command");
  const status = command.locator(".task-command-summary-status");
  await expect(command).toHaveAttribute("data-command-status", "inProgress");
  await expect(command).toHaveAttribute("data-command-tone", "active");
  await expect(status).toHaveText("In progress");
  await expect(command.locator(".task-command-summary-label")).toHaveText("cargo test");
  await expect(command.getByRole("button", { name: "View output" })).toBeVisible();
  await expect(command.locator("details")).toHaveCount(0);

  const commandHints = await enterActionHints(page);
  await expect(commandHints.getByLabel(/View output$/)).toBeVisible();
  await expect(commandHints.getByLabel(/(?:Expand|Collapse) Command$/)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.evaluate(() => document.fonts.ready);
  const scroller = page.locator(".task-conversation-scroll");
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll"));
  });
  expect(await scroller.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
  const running = await readingPlace(command, scroller);
  await command.evaluate((element) => {
    window.__commandRow = element;
  });
  await captureReviewScreenshot(page, testInfo, "command-running");

  const commandCompleted = commandEvent(now + 3_000, turnId, {
    status: "completed",
    exitCode: 0,
    durationMs: 1_600,
    output: "test result: ok",
  });
  await emitTaskEvent(page, threadId, commandCompleted, 2);
  await expect(command).toHaveAttribute("data-command-status", "completed");
  await expect(command).toHaveAttribute("data-command-tone", "neutral");
  await expect(status).toHaveText("Completed");
  await expect(command).toContainText("2s");
  await expect(command).not.toContainText("test result: ok");
  // The same row, as tall and where it was: what the reader follows has not
  // moved.
  expect(await readingPlace(command, scroller)).toEqual(running);
  expect(await command.evaluate((element) => element === window.__commandRow)).toBe(true);
  await captureReviewScreenshot(page, testInfo, "command-finished");

  const completed = turnEvent(
    "event_turn_completed",
    "turn_completed",
    now + 4_000,
    turnId,
    { status: "completed" },
  );
  const completedTask = {
    ...task,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    updatedMs: now + 4_000,
    recencyMs: now + 4_000,
  };
  await emitTaskSync(
    page,
    threadId,
    taskDetail(
      completedTask,
      [started, prompt, commandCompleted, completed],
      4,
    ),
    4,
  );
  await expect(page.locator(".task-command")).toHaveCount(0);
  const workDetails = page.locator("caffold-task-work-details > details");
  await activateActionHint(page, /Expand (?:Worked for|Work details)/);
  await expect(workDetails).toHaveAttribute("open", "");
  const completedCommand = workDetails.locator(
    ".task-work-details-command > caffold-task-command",
  );
  await expect(completedCommand).toHaveAttribute("data-command-status", "completed");
  await expect(completedCommand).toContainText("Completed");
});

test("a dialog opened on a running command follows it to its end where the reader left it", { tag: ["@server-changes", "@webkit"] }, async ({
  page,
}, testInfo) => {
  const threadId = "thread_command_component";
  const turnId = "turn_command_follow";
  const now = 1_767_450_000_000;
  // A script long enough for the dialog to scroll.
  const script = Array.from(
    { length: 60 },
    (_, index) => `cargo test --package crate_${index}`,
  ).join("\n");
  const task = activeTask(threadId, turnId, now);
  const started = turnEvent("event_turn_started", "turn_started", now, turnId, {
    status: "inProgress",
  });
  const running = commandEvent(now + 1_000, turnId, {
    command: script,
    status: "inProgress",
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, [started, running], 1) }),
  );
  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, [started, running], 1));

  const commandDialog = page.locator("caffold-task-command-dialog");
  const dialog = commandDialog.locator("caffold-task-content-dialog > dialog");
  const body = commandDialog.locator(".task-command-dialog-body");
  const status = dialog.locator("header p");
  const details = commandDialog.locator(".task-command-dialog-details dt");
  const outputSection = commandDialog.locator(".task-command-dialog-output");
  const block = outputSection.locator(":scope > caffold-task-code-block");
  const scrollTop = () => body.evaluate((element) => element.scrollTop);
  const scrollTo = (top) => body.evaluate((element, top) => {
    element.scrollTop = top;
  }, top);

  await page
    .locator(".task-command > caffold-task-command")
    .getByRole("button", { name: "View output" })
    .click();
  await expect(dialog).toHaveAttribute("open", "");
  await expect(status).toHaveText("In progress");
  await expect(details).toHaveText(["Command", "Working directory", "Status"]);
  await expect(outputSection.locator(":scope > pre")).toHaveText("(No output yet)");
  await captureReviewScreenshot(page, testInfo, "command-output-running");

  // Some agents report what a running command has printed so far.
  await scrollTo(240);
  await expect.poll(scrollTop).toBe(240);
  await emitTaskEvent(page, threadId, {
    ...running,
    payload: { ...running.payload, output: "Compiling caffold v0.30.0" },
  }, 2);
  await expect(block.locator("pre")).toHaveText("Compiling caffold v0.30.0");
  await expect(status).toHaveText("In progress");
  expect(await scrollTop()).toBe(240);

  await block.getByRole("button", { name: "Wrap code lines" }).click();
  await expect(block).toHaveAttribute("data-code-wrap", "on");
  await scrollTo(320);
  await expect.poll(scrollTop).toBe(320);
  const output = [
    "Compiling caffold v0.30.0",
    "test result: ok. 412 passed; 0 failed",
  ].join("\n");
  await emitTaskEvent(page, threadId, commandEvent(now + 3_000, turnId, {
    command: script,
    status: "completed",
    exitCode: 0,
    durationMs: 1_600,
    output,
  }), 3);
  await expect(status).toHaveText("Completed");
  await expect(details).toHaveText([
    "Command",
    "Working directory",
    "Status",
    "Duration",
    "Exit code",
  ]);
  expect(await block.locator("pre").evaluate((element) => element.textContent)).toBe(output);
  // Drawn into the same output block, which keeps its Wrap, and the dialog
  // where the reader left it.
  await expect(block).toHaveAttribute("data-code-wrap", "on");
  expect(await scrollTop()).toBe(320);
  await expect(dialog).toHaveAttribute("open", "");
  await captureReviewScreenshot(page, testInfo, "command-output-finished");
});

test("JSON a running command prints is formatted once the command ends", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const threadId = "thread_command_component";
  const turnId = "turn_command_json";
  const now = 1_767_450_000_000;
  const printed = JSON.stringify([
    { number: 711, title: "Prevent stalled shell responses from blocking updates" },
    { number: 710, title: "Hide agents that are not installed from the model menu" },
  ]);
  const task = activeTask(threadId, turnId, now);
  const started = turnEvent("event_turn_started", "turn_started", now, turnId, {
    status: "inProgress",
  });
  const running = commandEvent(now + 1_000, turnId, {
    command: "gh pr list --json number,title",
    status: "inProgress",
    output: printed,
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, [started, running], 1) }),
  );
  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, [started, running], 1));

  const dialog = page.locator("caffold-task-command-dialog > caffold-task-content-dialog > dialog");
  const status = dialog.locator("header p");
  const block = page.locator(
    "caffold-task-command-dialog .task-command-dialog-output > caffold-task-code-block",
  );
  const shown = () => block.locator("pre").evaluate((element) => element.textContent);
  await page
    .locator(".task-command > caffold-task-command")
    .getByRole("button", { name: "View output" })
    .click();
  await expect(status).toHaveText("In progress");
  // What a running command has printed so far may be the start of its JSON.
  await expect.poll(shown).toBe(printed);
  await expect(block.locator("[data-code-action]")).toHaveCount(2);
  await expect(block.getByRole("button", { name: /JSON/ })).toHaveCount(0);

  await emitTaskEvent(page, threadId, {
    ...running,
    payload: { ...running.payload, status: "completed", exitCode: 0, durationMs: 900 },
  }, 2);
  await expect(status).toHaveText("Completed");
  await expect.poll(shown).toBe(JSON.stringify(JSON.parse(printed), null, 2));
  await expect(block.getByRole("button", { name: "Stop formatting JSON" }))
    .toHaveAttribute("aria-pressed", "true");
  await captureReviewScreenshot(page, testInfo, "command-output-json");
});

test("a multi-line script reads as one line in the row and as its lines in the dialog", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  // The row shows the model's one-line form (why it exists is
  // commandPresentation's to say); the dialog shows the script's own lines.
  // The long first line is deliberate: it forces the ellipsis in the row and
  // wrapped lines in the dialog, the inconvenient halves of both contracts.
  const threadId = "thread_command_component";
  const turnId = "turn_command_script";
  const now = 1_767_450_000_000;
  const script =
    "sed -n '1,180p' docs/development/deeply/nested/runbooks/for-review-surfaces/macos-local-application-development-runbook-notes.md\nprintf 'x'\ngit status --short --branch";
  const task = activeTask(threadId, turnId, now);
  const started = turnEvent(
    "event_turn_started",
    "turn_started",
    now,
    turnId,
    { status: "inProgress" },
  );
  const scriptCompleted = commandEvent(now + 1_000, turnId, {
    command: script,
    status: "completed",
    exitCode: 0,
    durationMs: 900,
    output: "ok",
  });

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, [started, scriptCompleted], 1) }),
  );

  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(
    page,
    taskDetail(task, [started, scriptCompleted], 1),
  );

  const command = page.locator(".task-command > caffold-task-command");
  await expect(command).toHaveAttribute("data-command-status", "completed");
  const label = command.locator(".task-command-summary-label");
  await expect(label).toHaveText(
    "sed -n '1,180p' docs/development/deeply/nested/runbooks/for-review-surfaces/macos-local-application-development-runbook-notes.md printf 'x' git status --short --branch",
  );
  // The load-bearing assertion: toHaveText normalizes whitespace, so it would
  // match a label still carrying the raw newlines this test exists to refuse.
  expect(
    await label.evaluate((element) => element.textContent.includes("\n")),
  ).toBe(false);

  await activateActionHint(page, /View output$/);
  const dialog = page.locator("caffold-task-command-dialog > caffold-task-content-dialog > dialog");
  await expect(dialog).toHaveAttribute("open", "");
  const commandField = page
    .locator("caffold-task-command-dialog .task-command-dialog-details > div")
    .filter({ has: page.getByText("Command", { exact: true }) })
    .locator("code");
  expect(await commandField.evaluate((element) => element.textContent)).toBe(
    script,
  );
  const renderedLines = await commandField.evaluate((element) => {
    const style = getComputedStyle(element);
    return element.getBoundingClientRect().height / parseFloat(style.lineHeight);
  });
  expect(renderedLines).toBeGreaterThanOrEqual(2.5);
  await captureReviewScreenshot(page, testInfo, "command-script-dialog");
});

test("reads stored command output on demand and keeps the preview if it is gone", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  const threadId = "thread_command_component";
  const turnId = "stored_output";
  const now = 1_767_450_000_000;
  const task = activeTask(threadId, turnId, now);
  const preview = "start ... end";
  const detail = taskDetail(task, [
    turnEvent("event_turn_started", "turn_started", now, turnId, { status: "inProgress" }),
    commandEvent(now + 1_000, turnId, { output: preview, outputTruncated: true, status: "completed", exitCode: 0 }),
  ], 1);
  detail.provider = "muse";
  const reads = [];
  const first = Promise.withResolvers();
  const output = "start\n" + "1234567890".repeat(5000) + "\n가운데 🙂\nend";
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route(`**/api/tasks/${threadId}/commands/command_item/output`, async (route) => {
    reads.push(route.request().method());
    if (reads.length === 1) {
      await first.promise;
      return route.fulfill({ contentType: "text/plain", body: output });
    }
    return route.fulfill({ status: 404 });
  });
  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(page, detail);
  const open = page.locator("caffold-task-command").getByRole("button", { name: "View output" });
  await expect(open).toBeVisible();
  expect(reads).toEqual([]);
  const dialog = page.locator("caffold-task-command-dialog > caffold-task-content-dialog > dialog");
  const result = page.locator("caffold-task-command-dialog .task-command-dialog-output");
  await open.click();
  const notice = result.locator(':scope > [role="status"]');
  await expect(notice).toHaveText("Loading full output…");
  await expect.poll(() => reads).toEqual(["GET"]);
  first.resolve();
  await expect(result.locator("pre")).toHaveJSProperty("textContent", output);
  await expect(notice).toHaveCount(0);
  await expect.poll(() => result.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  expect(reads).toEqual(["GET"]);
  await dialog.getByRole("button", { name: "Close command output" }).click();
  await expect(dialog).not.toHaveAttribute("open", "");

  await open.click();
  await expect(notice).toHaveText("Full output is unavailable. Only the preview is shown.");
  await expect(result.locator("pre")).toHaveText(preview);
  await setPageDisplayLocale(page, "ko");
  await expect(notice).toHaveText("전체 출력을 불러올 수 없어 미리보기만 표시합니다.");
  await expect(dialog.getByRole("button", { name: "명령 출력 닫기" })).toBeVisible();
  const labelSize = await result.locator("h3").evaluate((node) => getComputedStyle(node).fontSize);
  await expect(notice).toHaveCSS("font-size", labelSize);
  expect(await notice.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  expect(reads).toEqual(["GET", "GET"]);
  await captureReviewScreenshot(page, testInfo, "stored-command-output-unavailable");
});

test("the output is a code block whose Copy and Wrap act on the output alone", { tag: "@server-steady" }, async ({
  page,
}) => {
  const threadId = "thread_command_component";
  const turnId = "turn_command_output_block";
  const now = 1_767_450_000_000;
  const output = [
    `error: ${"the dependency graph names a package this workspace no longer has; ".repeat(4)}`,
    "  --> Cargo.toml:12:1",
    "help: remove the entry or restore the package",
  ].join("\n");
  const task = activeTask(threadId, turnId, now);
  const events = [
    turnEvent("event_turn_started", "turn_started", now, turnId, {
      status: "inProgress",
    }),
    turnEvent("event_build", "command_execution", now + 1_000, turnId, {
      itemId: "build",
      command: "cargo build",
      cwd: "src",
      status: "failed",
      exitCode: 101,
      output,
    }),
    turnEvent("event_progress", "assistant_message", now + 1_500, turnId, {
      itemId: "progress",
      phase: "progress",
      text: "Checking that nothing else prints.",
    }),
    turnEvent("event_quiet", "command_execution", now + 2_000, turnId, {
      itemId: "quiet",
      command: "true",
      cwd: "src",
      status: "completed",
      exitCode: 0,
      output: "",
    }),
  ];
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, events, 1) }),
  );
  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, events, 1));
  await page.evaluate(() => {
    window.__copiedCode = [];
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async (text) => {
        window.__copiedCode.push(text);
      },
    });
  });

  const commands = page.locator(".task-command > caffold-task-command");
  await expect(commands).toHaveCount(2);
  const dialog = page.locator("caffold-task-command-dialog > caffold-task-content-dialog > dialog");
  const outputSection = page.locator("caffold-task-command-dialog .task-command-dialog-output");
  const block = outputSection.locator(":scope > caffold-task-code-block");
  const pre = block.locator("pre");

  await commands.nth(0).getByRole("button", { name: "View output" }).click();
  await expect(dialog).toHaveAttribute("open", "");
  await expect(block.locator(".code-block-label")).toHaveText("Plain text");
  expect(await pre.evaluate((element) => element.textContent)).toBe(output);

  await block.getByRole("button", { name: "Copy code" }).click();
  await expect.poll(() => page.evaluate(() => window.__copiedCode)).toEqual([output]);
  await expect(block.locator(".code-block-label")).toHaveText("Copied");

  await expect
    .poll(() => pre.evaluate((element) => element.scrollWidth > element.clientWidth + 1))
    .toBe(true);
  await pre.evaluate((element) => {
    element.scrollLeft = 80;
  });
  await block.getByRole("button", { name: "Wrap code lines" }).click();
  await expect(block).toHaveAttribute("data-code-wrap", "on");
  expect(await pre.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBeLessThanOrEqual(1);
  await block.getByRole("button", { name: "Stop wrapping code lines" }).click();
  await expect(block).toHaveAttribute("data-code-wrap", "off");
  await expect.poll(() => pre.evaluate((element) => element.scrollLeft)).toBe(80);

  // Each opening starts over, even for the same command.
  await block.getByRole("button", { name: "Wrap code lines" }).click();
  await expect(block).toHaveAttribute("data-code-wrap", "on");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toHaveAttribute("open", "");
  await commands.nth(0).getByRole("button", { name: "View output" }).click();
  await expect(block).toHaveAttribute("data-code-wrap", "off");
  await page.keyboard.press("Escape");

  // A command that printed nothing leaves a note, not a code block.
  await commands.nth(1).getByRole("button", { name: "View output" }).click();
  await expect(dialog).toHaveAttribute("open", "");
  await expect(block).toHaveCount(0);
  await expect(outputSection.locator(":scope > pre")).toHaveText("(No output)");
});

test("a short output sits right under the command's details and leaves the rest of the dialog empty", { tag: "@server-steady" }, async ({
  page,
}) => {
  const threadId = "thread_command_short";
  const turnId = "turn_command_short";
  const now = 1_767_450_000_000;
  const task = activeTask(threadId, turnId, now);
  const events = [
    turnEvent("event_turn_started", "turn_started", now, turnId, { status: "inProgress" }),
    commandEvent(now + 1_000, turnId, {
      command: "git status --short --branch",
      status: "failed",
      exitCode: 128,
      durationMs: 900,
      output: "fatal: not a git repository (or any of the parent directories): .git",
    }),
  ];
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, events, 1) }),
  );
  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, events, 1));

  await page.getByRole("button", { name: "View output" }).click();
  const dialog = page.locator("caffold-task-command-dialog > caffold-task-content-dialog > dialog");
  await expect(dialog).toHaveAttribute("open", "");
  await waitForDialogMotion(dialog);
  const roomAfter = await page
    .locator("caffold-task-command-dialog .task-command-dialog-body")
    .evaluate((body) => {
      const output = body.querySelector(".task-command-dialog-output").getBoundingClientRect();
      return body.getBoundingClientRect().bottom - parseFloat(getComputedStyle(body).paddingBottom) - output.bottom;
    });
  // Spread over the height, the output's section would reach the body's end.
  expect(roomAfter).toBeGreaterThan(0);
});

test("the output dialog opens as a sheet along a phone's bottom edge", { tag: "@phone" }, async ({ page }) => {
  const threadId = "thread_command_sheet";
  const turnId = "turn_command_sheet";
  const now = 1_767_450_000_000;
  const task = activeTask(threadId, turnId, now);
  const events = [
    turnEvent("event_turn_started", "turn_started", now, turnId, { status: "inProgress" }),
    commandEvent(now + 1_000, turnId, {
      command: "git status --short --branch",
      status: "completed",
      exitCode: 0,
      durationMs: 900,
      output: "## main",
    }),
  ];
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, events, 1) }),
  );
  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, events, 1));
  await expect(page.locator(".task-command > caffold-task-command")).toHaveAttribute("data-command-status", "completed");

  await activateActionHint(page, /View output$/);
  const dialog = page.locator("caffold-task-command-dialog > caffold-task-content-dialog > dialog");
  await expect(dialog).toHaveAttribute("open", "");
  const frame = await dialog.evaluate(dialogFrame, { end: ".task-command-dialog-body" });
  expect(frame).toMatchObject({
    gaps: [0, 0, 0.625 * frame.rem, 0],
    corners: ["16px", "16px", "0px", "0px"],
    bottomBorder: "0px",
    endRoom: 2 * frame.rem,
  });
});

function activeTask(threadId, turnId, startedAtMs) {
  return {
    id: threadId,
    threadId,
    ...canonicalTaskState("active", {
      turnId,
      startedAtMs,
      latestTurnStatus: "inProgress",
    }),
    title: "Command component ownership",
    preview: "Running cargo test",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: startedAtMs,
    updatedMs: startedAtMs,
    recencyMs: startedAtMs,
    lastEventSummary: "Running command",
    unseen: false,
  };
}

function commandEvent(anchorMs, turnId, payload) {
  return turnEvent(
    "event_command",
    "command_execution",
    anchorMs,
    turnId,
    {
      itemId: "command_item",
      command: "cargo test",
      cwd: "src",
      ...payload,
    },
  );
}

function turnEvent(id, type, anchorMs, turnId, payload = {}) {
  return {
    id,
    threadId: "thread_command_component",
    type,
    summary: type.replaceAll("_", " "),
    payload: { turnId, ...payload },
    position: { anchorMs, index: 0 },
  };
}

function taskDetail(task, events, revision) {
  return {
    threadId: task.threadId,
    syncState: "ready",
    revision,
    eventRevision: revision,
    task,
    events,
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
  };
}

async function emitTaskEvent(page, threadId, event, revision) {
  await page.evaluate(({ threadId, event, revision }) => {
    const source = window.__commandEventSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${threadId}/stream`),
    );
    source.emit("task-event", {
      threadId,
      revision,
      eventRevision: revision,
      event,
    });
  }, { threadId, event, revision });
}

async function emitTaskSync(page, threadId, detail, revision) {
  await page.evaluate(({ threadId, detail, revision }) => {
    const source = window.__commandEventSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${threadId}/stream`),
    );
    source.emit("task-sync", { threadId, revision, detail });
  }, { threadId, detail, revision });
}

// Where a row stands on screen, and where the conversation holding it is
// scrolled to.
async function readingPlace(row, scroller) {
  const { top, height } = await row.evaluate((element) =>
    element.getBoundingClientRect().toJSON(),
  );
  const { scrollTop, scrollHeight } = await scroller.evaluate((element) => ({
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
  }));
  return { top, height, scrollTop, scrollHeight };
}
