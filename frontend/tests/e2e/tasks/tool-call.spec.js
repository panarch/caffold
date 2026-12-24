import { expect, test } from "@playwright/test";
import {
  actionHintDialog,
  activateActionHint,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { dialogFrame, waitForDialogMotion } from "../support/dialog-frame.js";
import {
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";
import { textReach } from "../support/text-reach.js";
import { OTHER_WORK, TOOL_CALLS } from "../support/tool-call-fixture.js";

const taskId = "thread_tool_call";
const turnId = "turn_tool_call";
const now = 1_767_450_000_000;

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await installEventSourceMock(page, {
    registryKey: "__toolCallSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
});

test("a tool call is one line that measures as a finished command's", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await openTask(page, activeTask(), [
    started(),
    prompt(),
    commandEvent("fmt", now + 1_000, {
      command: "cargo fmt --check",
      status: "completed",
      exitCode: 0,
      durationMs: 1_250,
    }),
    toolCall("codexMcp", now + 2_000),
    progress("between", now + 2_500),
    toolCall("failed", now + 3_000),
    progress("retry", now + 3_500),
    toolCall("grokRunning", now + 4_000),
    progress("checking", now + 4_500),
    toolCall("longName", now + 5_000),
  ]);

  const conversation = page.locator("caffold-conversation");
  const command = conversation.locator(
    '.task-command > caffold-command[data-command-status="completed"]',
  );
  const rows = conversation.locator(".task-tool-call > caffold-tool-call");
  await expect(rows).toHaveCount(4);
  const commandRow = await rowGeometry(command, "command");
  for (let index = 0; index < 4; index += 1) {
    const row = await rowGeometry(rows.nth(index), "tool-call");
    expect(row.height).toBeCloseTo(commandRow.height, 1);
    expect(row.status).toBeCloseTo(commandRow.status, 1);
    expect(row.action).toBeCloseTo(commandRow.action, 1);
    expect(row.border).toBe(commandRow.border);
  }
  // The name starts where the command does after the same status word.
  expect((await rowGeometry(rows.nth(0), "tool-call")).label).toBeCloseTo(
    commandRow.label,
    1,
  );
  // View details reaches past its text on both sides, as View output does.
  const reach = await textReach(
    rows.nth(0).getByRole("button", { name: "View details" }),
  );
  expect(reach.left).toBeCloseTo(reach.reach, 1);
  expect(reach.right).toBeCloseTo(reach.reach, 1);

  const codex = rows.nth(0);
  await expect(codex.locator(".task-tool-call-summary-status")).toHaveText("Completed");
  await expect(codex.locator(".task-tool-call-summary-label")).toHaveText("create_note");
  // In a conversation column 600px wide or narrower a row drops its server
  // and duration, as a command row drops its duration.
  const meta = codex.locator(".task-tool-call-summary-meta");
  const column = await conversation
    .locator(".task-conversation-scroll")
    .evaluate((scroll) => {
      const style = getComputedStyle(scroll);
      return (
        scroll.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight)
      );
    });
  if (column <= 600) {
    await expect(meta).toBeHidden();
  } else {
    await expect(meta).toHaveText("caffold · 2s");
  }

  await expect(rows.nth(1)).toHaveAttribute("data-tool-call-tone", "danger");
  await expect(rows.nth(1).locator(".task-tool-call-summary-status")).toHaveText("Failed");
  await expect(rows.nth(2)).toHaveAttribute("data-tool-call-tone", "active");
  await expect(rows.nth(2).locator(".task-tool-call-summary-status")).toHaveText(
    "In progress",
  );
  expect(
    await rows.nth(3).evaluate((element) => {
      const label = element.shadowRoot.querySelector(".task-tool-call-summary-label");
      return {
        ellipsized: label.scrollWidth > label.clientWidth,
        overflow: element.scrollWidth - element.clientWidth,
      };
    }),
  ).toEqual({ ellipsized: true, overflow: 0 });

  await captureReviewScreenshot(page, testInfo, "tool-call-rows");
});

test("View details shows what a call was given and what came back, piece by piece", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await openTask(page, activeTask(), [
    started(),
    prompt(),
    toolCall("codexMcp", now + 1_000),
    progress("first", now + 1_500),
    toolCall("claudeScreenshot", now + 2_000),
    progress("second", now + 2_500),
    toolCall("claudeToolSearch", now + 3_000),
  ]);

  const rows = page.locator(".task-tool-call > caffold-tool-call");
  const toolCallDialog = page.locator("caffold-tool-call-dialog");
  const dialog = toolCallDialog.locator("caffold-content-dialog > dialog");
  const parts = toolCallDialog.locator('[data-tool-call-dialog-section="result"] pre');
  const viewDetails = rows.nth(0).getByRole("button", { name: "View details" });
  await viewDetails.click();

  await expect(dialog).toBeVisible();
  await expect(dialog.locator("h2")).toHaveText("Tool call details");
  expect(await detailRows(toolCallDialog)).toEqual([
    ["Tool", "create_note"],
    ["Server", "caffold"],
    ["Status", "Completed"],
    ["Duration", "2s"],
  ]);
  await expect(toolCallDialog.locator('[data-tool-call-dialog-section="input"] pre')).toHaveText(
    JSON.stringify(TOOL_CALLS.codexMcp.input, null, 2),
  );
  // JSON that came back as text reads indented as the JSON piece does.
  await expect(parts).toHaveText([
    '{\n  "noteId": "n-1",\n  "contentVersion": 1\n}',
    JSON.stringify(TOOL_CALLS.codexMcp.result[1].value, null, 2),
  ]);
  expect(
    await dialog.evaluate((element) => {
      const card = element.querySelector(".content-dialog-card");
      const title = element.querySelector("h2");
      return {
        card: card.scrollWidth - card.clientWidth,
        title: title.scrollWidth - title.clientWidth,
      };
    }),
  ).toEqual({ card: 0, title: 0 });
  await captureReviewScreenshot(page, testInfo, "tool-call-details");

  await dialog.getByRole("button", { name: "Close tool call details" }).click();
  await expect(dialog).toBeHidden();
  await expect(viewDetails).toBeFocused();

  await rows.nth(1).getByRole("button", { name: "View details" }).click();
  await expect(parts).toHaveText(["(image/png not shown)", "(Binary content not shown)"]);
  await captureReviewScreenshot(page, testInfo, "tool-call-details-binary");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await rows.nth(2).getByRole("button", { name: "View details" }).click();
  await expect(parts).toHaveText(
    TOOL_CALLS.claudeToolSearch.result.map(({ value }) => JSON.stringify(value, null, 2)),
  );
});

test("a call that looked at an image shows the file as it is now, with a preview over the details", { tag: ["@server-steady", "@webkit"] }, async ({
  page,
}, testInfo) => {
  const requested = [];
  await page.route(/\/api\/task-image\?/, (route) => {
    requested.push(new URL(route.request().url()).searchParams.get("path"));
    return route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    });
  });
  await openTask(page, activeTask(), [started(), prompt(), toolCall("codexImageView", now + 1_000)]);

  const row = page.locator(".task-tool-call > caffold-tool-call");
  await expect(row.locator(".task-tool-call-summary-label")).toHaveText("view_image");
  const toolCallDialog = page.locator("caffold-tool-call-dialog");
  const dialog = toolCallDialog.locator("caffold-content-dialog > dialog");
  const image = toolCallDialog.locator('[data-tool-call-dialog-section="image"]');
  expect(requested, "the file is read only once its details open").toEqual([]);

  await row.getByRole("button", { name: "View details" }).click();
  await expect(dialog).toBeVisible();
  await expect(image.locator("h3")).toHaveText("Current image");
  await expect(toolCallDialog.locator('[data-tool-call-dialog-section="result"]')).toHaveCount(0);
  await expect(image.locator(".task-message-attachment-name")).toHaveText("red.png");
  const preview = image.getByRole("button", { name: "Preview red.png" });
  await expect(preview.locator("img")).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => preview.locator("img").evaluate((picture) => picture.naturalWidth)).toBeGreaterThan(0);
  expect(requested).toEqual([TOOL_CALLS.codexImageView.imagePath]);
  await captureReviewScreenshot(page, testInfo, "tool-call-details-image");

  // The picture's Preview is one of the details' keyboard hints.
  const previewHost = page.locator("caffold-tasks-page > caffold-image-preview-dialog");
  const previewDialog = previewHost.locator(":scope > caffold-content-dialog > dialog");
  await waitForDialogMotion(dialog);
  await page.keyboard.press("f");
  const hints = actionHintDialog(page);
  const badge = hints.getByRole("button", { name: / — Preview red\.png$/ });
  await expect(badge).toHaveCount(1);
  await page.keyboard.type((await badge.getAttribute("data-action-hint-code")).toLowerCase());
  await expect(hints).toBeHidden();
  await expect(previewDialog).toBeVisible();
  await expect(previewDialog.locator("header p")).toHaveText("red.png");
  await expect
    .poll(() => previewHost.locator("[data-task-image-preview-image]").evaluate((picture) => picture.naturalWidth))
    .toBeGreaterThan(0);
  await captureReviewScreenshot(page, testInfo, "tool-call-details-image-preview");

  // The preview lies over the details and leaves them as they were.
  await page.keyboard.press("Escape");
  await expect(previewDialog).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(preview).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Each opening reads the file again, as it is then.
  const readBefore = requested.length;
  await row.getByRole("button", { name: "View details" }).click();
  await expect(preview.locator("img")).toHaveAttribute("src", /^blob:/);
  expect(requested).toHaveLength(readBefore + 1);
});

test("a dialog opened on a running call shows its result once the call ends", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const running = toolCall("grokRunning", now + 1_000);
  await openTask(page, activeTask(), [started(), prompt(), running]);

  const toolCallDialog = page.locator("caffold-tool-call-dialog");
  const dialog = toolCallDialog.locator("caffold-content-dialog > dialog");
  const parts = toolCallDialog.locator('[data-tool-call-dialog-section="result"] pre');
  await page
    .locator(".task-tool-call > caffold-tool-call")
    .getByRole("button", { name: "View details" })
    .click();
  await expect(parts).toHaveText(["(No result yet)"]);
  expect(await detailRows(toolCallDialog)).toEqual([
    ["Tool", "caffold__create_note_directory"],
    ["Status", "In progress"],
  ]);
  await captureReviewScreenshot(page, testInfo, "tool-call-details-running");

  await emitTaskEvent(
    page,
    {
      ...running,
      summary: "caffold__create_note_directory: completed",
      payload: { ...running.payload, ...TOOL_CALLS.grokFinished },
    },
    2,
  );

  await expect(parts).toHaveText(['{\n  "directoryId": "d-1"\n}']);
  await expect(
    toolCallDialog.getByRole("button", { name: "Stop formatting JSON" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(await detailRows(toolCallDialog)).toEqual([
    ["Tool", "caffold__create_note_directory"],
    ["Server", "caffold"],
    ["Status", "Completed"],
  ]);
  await expect(dialog).toBeVisible();
  await captureReviewScreenshot(page, testInfo, "tool-call-details-finished");
});

test("a call says when it had no input or no result", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await openTask(page, activeTask(), [
    started(),
    prompt(),
    toolCall("noInput", now + 1_000),
    progress("between", now + 1_500),
    toolCall("antigravitySearchReloaded", now + 2_000),
  ]);

  const rows = page.locator(".task-tool-call > caffold-tool-call");
  const toolCallDialog = page.locator("caffold-tool-call-dialog");
  const dialog = toolCallDialog.locator("caffold-content-dialog > dialog");
  const input = toolCallDialog.locator('[data-tool-call-dialog-section="input"] pre');
  const parts = toolCallDialog.locator('[data-tool-call-dialog-section="result"] pre');

  await rows.nth(0).getByRole("button", { name: "View details" }).click();
  await expect(input).toHaveText("(No input)");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await rows.nth(1).getByRole("button", { name: "View details" }).click();
  await expect(input).toHaveText(
    JSON.stringify(TOOL_CALLS.antigravitySearchReloaded.input, null, 2),
  );
  await expect(parts).toHaveText(["(No result)"]);
  await captureReviewScreenshot(page, testInfo, "tool-call-details-no-result");
});

test("a finished turn's work details hold the call's row and other work's card", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const task = {
    ...activeTask(),
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  };
  await openTask(page, task, [
    started(),
    prompt(),
    toolCall("antigravityMcp", now + 1_000),
    otherWork("subagent", now + 2_000),
    finalMessage(now + 3_000),
    turnCompleted(now + 4_000),
  ]);

  const workDetails = page.locator("caffold-work-details > details");
  await activateActionHint(page, /Expand (?:Worked for|Work details)/);
  await expect(workDetails).toHaveAttribute("open", "");
  const row = workDetails.locator(".task-work-details-tool-call > caffold-tool-call");
  await expect(row.locator(".task-tool-call-summary-label")).toHaveText("rename_current_task");
  const card = workDetails.locator('.task-work-details-item[data-event-type="other_work"]');
  await expect(card.locator("header strong")).toHaveText("Working with a subagent");
  await expect(card).toContainText("Status: completed");
  await captureReviewScreenshot(page, testInfo, "tool-call-work-details");

  const toolCallDialog = page.locator("caffold-tool-call-dialog");
  const dialog = toolCallDialog.locator("caffold-content-dialog > dialog");
  await activateActionHint(page, "View details");
  await expect(dialog).toBeVisible();
  await expect(toolCallDialog.locator('[data-tool-call-dialog-section="input"] pre')).toHaveText(
    JSON.stringify(TOOL_CALLS.antigravityMcp.input, null, 2),
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(row.getByRole("button", { name: "View details" })).toBeFocused();
});

test("the input and each piece with text in it are code blocks to copy and wrap", { tag: "@server-steady" }, async ({
  page,
}) => {
  const input = {
    name: "Release notes",
    content: `# Release notes\n\n${"- tool calls show what they were given and what came back. ".repeat(4)}`,
  };
  await openTask(page, activeTask(), [
    started(),
    prompt(),
    toolCall("codexMcp", now + 1_000, { input }),
    progress("first", now + 1_500),
    toolCall("claudeScreenshot", now + 2_000),
    progress("second", now + 2_500),
    toolCall("noInput", now + 3_000),
  ]);
  await page.evaluate(() => {
    window.__copiedCode = [];
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async (text) => {
        window.__copiedCode.push(text);
      },
    });
  });

  const rows = page.locator(".task-tool-call > caffold-tool-call");
  const toolCallDialog = page.locator("caffold-tool-call-dialog");
  const dialog = toolCallDialog.locator("caffold-content-dialog > dialog");
  const inputSection = toolCallDialog.locator('[data-tool-call-dialog-section="input"]');
  const resultSection = toolCallDialog.locator('[data-tool-call-dialog-section="result"]');
  const inputBlock = inputSection.locator("caffold-code-block");
  const inputPre = inputBlock.locator("pre");

  await rows.nth(0).getByRole("button", { name: "View details" }).click();
  await expect(inputBlock.locator(".code-block-label")).toHaveText("JSON");
  await expect(resultSection.locator("caffold-code-block .code-block-label")).toHaveText([
    "Plain text",
    "JSON",
  ]);

  // Copy takes the JSON as it is shown, indented.
  await inputBlock.getByRole("button", { name: "Copy code" }).click();
  await expect
    .poll(() => page.evaluate(() => window.__copiedCode))
    .toEqual([JSON.stringify(input, null, 2)]);
  await expect(inputBlock.locator(".code-block-label")).toHaveText("Copied");

  await expect
    .poll(() => inputPre.evaluate((element) => element.scrollWidth > element.clientWidth + 1))
    .toBe(true);
  await inputPre.evaluate((element) => {
    element.scrollLeft = 80;
  });
  await inputBlock.getByRole("button", { name: "Wrap code lines" }).click();
  await expect(inputBlock).toHaveAttribute("data-code-wrap", "on");
  expect(await inputPre.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBeLessThanOrEqual(1);
  await inputBlock.getByRole("button", { name: "Stop wrapping code lines" }).click();
  await expect(inputBlock).toHaveAttribute("data-code-wrap", "off");
  await expect.poll(() => inputPre.evaluate((element) => element.scrollLeft)).toBe(80);
  await inputBlock.getByRole("button", { name: "Wrap code lines" }).click();
  await expect(inputBlock).toHaveAttribute("data-code-wrap", "on");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Pictures and a missing input leave notes, not code blocks.
  await rows.nth(1).getByRole("button", { name: "View details" }).click();
  await expect(resultSection.locator("caffold-code-block")).toHaveCount(0);
  await expect(resultSection.locator("caffold-tool-call-piece > pre")).toHaveText([
    "(image/png not shown)",
    "(Binary content not shown)",
  ]);
  await page.keyboard.press("Escape");
  await rows.nth(2).getByRole("button", { name: "View details" }).click();
  await expect(inputBlock).toHaveCount(0);
  await expect(inputSection.locator("caffold-tool-call-piece > pre")).toHaveText("(No input)");
  await page.keyboard.press("Escape");

  // Each opening starts over.
  await rows.nth(0).getByRole("button", { name: "View details" }).click();
  await expect(inputBlock).toHaveAttribute("data-code-wrap", "off");
});

test("a dialog's code block measures as the conversation's", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  const task = {
    ...activeTask(),
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  };
  await openTask(page, task, [
    started(),
    prompt(),
    toolCall("codexMcp", now + 1_000),
    turnEvent("event_final", "assistant_message", now + 2_000, {
      itemId: "final",
      phase: "final",
      text: 'The note is filed.\n\n```json\n{\n  "noteId": "n-1"\n}\n```',
    }),
    turnCompleted(now + 3_000),
  ]);

  const conversationBlock = page.locator("caffold-assistant-message caffold-code-block");
  await expect(conversationBlock.locator(".code-block-label")).toHaveText("json");
  const reference = await blockGeometry(conversationBlock);

  await page.locator("caffold-work-details > details > summary").click();
  await page
    .locator(".task-work-details-tool-call > caffold-tool-call")
    .getByRole("button", { name: "View details" })
    .click();
  const toolCallDialog = page.locator("caffold-tool-call-dialog");
  const dialog = toolCallDialog.locator("caffold-content-dialog > dialog");
  const blocks = toolCallDialog.locator("caffold-code-block");
  await expect(blocks).toHaveCount(3);
  await waitForDialogMotion(dialog);

  // The section's gap spaces the blocks, not the margin a block keeps in prose.
  expect(await blocks.evaluateAll((elements) => elements.map((element) => getComputedStyle(element).marginBottom)))
    .toEqual(["0px", "0px", "0px"]);
  const geometries = [];
  for (const block of await blocks.all()) {
    geometries.push(await blockGeometry(block));
  }
  // The text piece holding JSON offers Format JSON before Wrap and Copy.
  expect(geometries.map(({ buttons }) => buttons.length)).toEqual([2, 3, 2]);
  for (const geometry of geometries) {
    expect(geometry.header).toBeCloseTo(reference.header, 1);
    expect(geometry.buttons.slice(-2)).toEqual(reference.buttons);
    expect(geometry.buttons[0]).toEqual(reference.buttons[0]);
    expect(geometry.border).toBe(reference.border);
    expect(geometry.overflow).toEqual({ host: 0, label: 0, actionsInside: true });
  }
  await captureReviewScreenshot(page, testInfo, "tool-call-details-code-blocks");
});

test("each code block's Wrap, Copy, and scrolling are in the dialog's keyboard modes", { tag: "@server-steady" }, async ({
  page,
}) => {
  // Every piece has a line too long for its block, so each block can scroll.
  const long = "a line long enough to scroll sideways in any dialog width ".repeat(4);
  const input = { content: long };
  await openTask(page, activeTask(), [
    started(),
    prompt(),
    toolCall("codexMcp", now + 1_000, {
      input,
      result: [
        { type: "text", text: long },
        { type: "json", value: { summary: long } },
      ],
    }),
  ]);
  await page.evaluate(() => {
    window.__copiedCode = [];
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async (text) => {
        window.__copiedCode.push(text);
      },
    });
  });

  const toolCallDialog = page.locator("caffold-tool-call-dialog");
  const dialog = toolCallDialog.locator("caffold-content-dialog > dialog");
  const blocks = toolCallDialog.locator("caffold-code-block");
  const viewDetails = page
    .locator(".task-tool-call > caffold-tool-call")
    .getByRole("button", { name: "View details" });
  const close = dialog.getByRole("button", { name: "Close tool call details", exact: true });

  const typeHint = async (label) => {
    await page.keyboard.press("f");
    const hints = actionHintDialog(page);
    const badges = hints.getByRole("button", { name: new RegExp(` — ${label}$`) });
    await expect(badges).toHaveCount(3);
    const code = await badges.first().getAttribute("data-action-hint-code");
    await page.keyboard.type(code.toLowerCase());
    await expect(hints).toBeHidden();
  };

  await viewDetails.click();
  await expect(close).toBeFocused();
  await waitForDialogMotion(dialog);
  await typeHint("Copy code");
  await expect.poll(() => page.evaluate(() => window.__copiedCode.length)).toBe(1);
  await expect(blocks.locator(".code-block-label")).toContainText(["Copied"]);
  await typeHint("Wrap code lines");
  await expect(toolCallDialog.locator('caffold-code-block[data-code-wrap="on"]')).toHaveCount(1);

  // Opening the same call again starts every block over, so each scrolls
  // sideways again.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await viewDetails.click();
  await expect(close).toBeFocused();
  await expect(toolCallDialog.locator('caffold-code-block[data-code-wrap="on"]')).toHaveCount(0);
  await waitForDialogMotion(dialog);

  await page.keyboard.press("s");
  const selector = dialog.locator(
    ":scope > caffold-keyboard-navigation-presentation caffold-scroll-surface-selector > dialog:modal",
  );
  await expect(selector).toBeVisible();
  expect(
    await selector
      .locator("button[data-scroll-surface-code]")
      .evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("aria-label").replace(/^[A-Z]+ — /, "")),
      ),
  ).toEqual(expect.arrayContaining(["Tool call input", "Tool call result 1", "Tool call result 2"]));
});

test("the details dialog opens as a sheet along a phone's bottom edge", { tag: "@phone" }, async ({ page }) => {
  await openTask(page, activeTask(), [started(), prompt(), toolCall("codexMcp", now + 1_000)]);
  await page
    .locator(".task-tool-call > caffold-tool-call")
    .getByRole("button", { name: "View details" })
    .click();
  const toolCallDialog = page.locator("caffold-tool-call-dialog");
  const dialog = toolCallDialog.locator("caffold-content-dialog > dialog");
  await expect(dialog).toBeVisible();

  const frame = await dialog.evaluate(dialogFrame, { end: ".task-tool-call-dialog-body" });
  expect(frame).toMatchObject({
    gaps: [0, 0, 0.625 * frame.rem, 0],
    corners: ["16px", "16px", "0px", "0px"],
    bottomBorder: "0px",
    endRoom: 2 * frame.rem,
  });
});

function activeTask() {
  return {
    id: taskId,
    taskId,
    ...canonicalTaskState("active", {
      turnId,
      startedAtMs: now,
      latestTurnStatus: "inProgress",
    }),
    title: "Tool calls",
    preview: "Calling tools",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Calling tools",
    unseen: false,
  };
}

function started() {
  return turnEvent("event_turn_started", "turn_started", now, {
    status: "inProgress",
  });
}

function prompt() {
  return turnEvent("event_prompt", "user_message", now + 100, {
    itemId: "prompt",
    text: "Take notes on the release.",
  });
}

// Finished calls in a row fold into one group; a message between two keeps
// each on a line of its own.
function progress(itemId, anchorMs) {
  return turnEvent(`event_${itemId}`, "assistant_message", anchorMs, {
    itemId,
    phase: "progress",
    text: "Checking the next one.",
  });
}

function finalMessage(anchorMs) {
  return turnEvent("event_final", "assistant_message", anchorMs, {
    itemId: "final",
    phase: "final",
    text: "The notes are written.",
  });
}

function turnCompleted(anchorMs) {
  return turnEvent("event_turn_completed", "turn_completed", anchorMs, {
    status: "completed",
  });
}

function commandEvent(itemId, anchorMs, payload) {
  return turnEvent(`event_command_${itemId}`, "command_execution", anchorMs, {
    itemId,
    cwd: "src",
    ...payload,
  });
}

function toolCall(name, anchorMs, overrides = {}) {
  return turnEvent(`event_tool_${name}`, "tool_call", anchorMs, {
    itemId: `tool_${name}`,
    ...TOOL_CALLS[name],
    ...overrides,
  });
}

function otherWork(name, anchorMs) {
  return turnEvent(`event_work_${name}`, "other_work", anchorMs, {
    itemId: `work_${name}`,
    ...OTHER_WORK[name],
  });
}

function turnEvent(id, type, anchorMs, payload = {}) {
  return {
    id,
    taskId,
    type,
    summary: type.replaceAll("_", " "),
    payload: { turnId, ...payload },
    position: { anchorMs, index: 0 },
  };
}

function taskDetail(task, events, revision) {
  return {
    taskId: task.taskId,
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

async function openTask(page, task, events) {
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${taskId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, events, 1) }),
  );
  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, events, 1));
}

async function emitTaskEvent(page, event, revision) {
  await page.evaluate(({ taskId, event, revision }) => {
    const source = window.__toolCallSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${taskId}/stream`),
    );
    source.emit("task-event", {
      taskId,
      revision,
      eventRevision: revision,
      event,
    });
  }, { taskId, event, revision });
}

// A row's frame and the edges of what it shows, measured from the top of the
// conversation list so scrolling cannot move them.
async function rowGeometry(row, kind) {
  return row.evaluate((element, kind) => {
    const box = element.getBoundingClientRect();
    const list = element.closest(".task-conversation").getBoundingClientRect();
    const edge = (part, side) =>
      element.shadowRoot
        .querySelector(`.task-${kind}-summary-${part}`)
        .getBoundingClientRect()[side];
    return {
      top: box.top - list.top,
      height: box.height,
      status: edge("status", "left"),
      label: edge("label", "left"),
      action: edge("action", "right"),
      border: parseFloat(getComputedStyle(element).borderTopWidth),
    };
  }, kind);
}

// A code block's header height, button sizes, frame, and whether anything in
// its header spills or clips.
async function blockGeometry(block) {
  return block.evaluate((element) => {
    const root = element.shadowRoot;
    const header = root.querySelector(".code-block-header");
    const label = root.querySelector(".code-block-label");
    const actions = root.querySelector(".code-block-actions");
    return {
      header: header.getBoundingClientRect().height,
      buttons: [...actions.querySelectorAll("button")].map((button) => {
        const box = button.getBoundingClientRect();
        return [Math.round(box.width * 10) / 10, Math.round(box.height * 10) / 10];
      }),
      border: getComputedStyle(element).borderTopWidth,
      overflow: {
        host: element.scrollWidth - element.clientWidth,
        label: label.scrollWidth - label.clientWidth,
        actionsInside:
          actions.getBoundingClientRect().right <= header.getBoundingClientRect().right + 0.5,
      },
    };
  });
}

async function detailRows(toolCallDialog) {
  return toolCallDialog
    .locator(".task-tool-call-dialog-details > div")
    .evaluateAll((rows) =>
      rows.map((row) => [
        row.querySelector("dt").textContent.trim(),
        row.querySelector("dd").textContent.trim(),
      ]),
    );
}
