import { expect, test } from "@playwright/test";
import {
  enterActionHints,
  waitForActionHintTarget,
  workspaceTargets,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import {
  canonicalTaskState,
  captureReviewScreenshot,
} from "../support/task-fixtures.js";

// The leading zero-width space is dropped when the Markdown is drawn, so a
// copy that keeps it is copying the text the conversation holds.
const FINAL_RESPONSE = [
  "\u200B## Planner review",
  "",
  "Inline `planner.rs` stays inline.",
  "",
  "```sh",
  "printf '<user>&'",
  "```",
  "",
  "- first",
  "- second",
].join("\n");
const FOLDED_RESPONSE =
  "I am checking the planner diff before the final answer.";
const INLINE_RESPONSE = "Interim output\n\n```text\ninterim-only\n```";
// What another Task sent, as the server hands it on without its Caffold block.
const AGENT_PROMPT =
  "## Release check\n\nRead `CHANGELOG.md` and reply with what is **missing**.";
const SENT_BY_AGENT = {
  type: "task-prompt",
  fromTaskId: "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d93",
  requestId: "3f9c2a71-5b0e-4d8a-9c41-7e2b6d0f18a3",
  header: '```caffold\ntype = "task-prompt"\n```',
};

test.beforeEach(async ({ context, page }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await installBrowserDefaults(page);
});

test("offers Copy beside every message time without growing the meta line", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const scenario = await seedMessageCopyTask(
    page,
    "thread_message_copy_layout_" + testInfo.project.name,
    { activeTurn: true },
  );
  const tasksPage = page.locator("caffold-tasks-page");
  const finalMessage = tasksPage.locator(
    'caffold-task-assistant-message[data-message-phase="final"]',
  );
  const inlineMessage = tasksPage.locator(
    '.task-assistant-message > caffold-task-assistant-message[data-message-phase="progress"]',
  );
  const personPrompt = tasksPage.locator(
    '.task-message[data-message-role="user"] > caffold-task-user-message:not([data-sent-by-agent])',
  );
  const agentPrompt = tasksPage.locator(
    '.task-message[data-message-role="user"] > caffold-task-user-message[data-sent-by-agent]',
  );
  const workDetails = tasksPage.locator("caffold-task-work-details");
  const foldedMessage = workDetails.locator(
    ".task-work-details-message > caffold-task-assistant-message",
  );
  const foldedPrompt = workDetails.locator(
    ".task-work-details-message > caffold-task-user-message",
  );
  const copyButtons = (message) =>
    message.getByRole("button", { name: "Copy message" });

  for (const message of [finalMessage, inlineMessage]) {
    await expect(copyButtons(message)).toHaveCount(1);
    await expect(
      message.locator(":scope > .task-assistant-message-header > caffold-copy-value"),
    ).toHaveCount(1);
  }
  for (const prompt of [personPrompt, agentPrompt]) {
    await expect(copyButtons(prompt)).toHaveCount(1);
    await expect(
      prompt.locator(":scope > .task-user-message-header > caffold-copy-value"),
    ).toHaveCount(1);
  }
  await expect(
    tasksPage.locator(".task-thinking").getByRole("button", { name: /Copy/ }),
  ).toHaveCount(0);

  const summary = workDetails.locator(":scope > details > summary");
  await summary.scrollIntoViewIfNeeded();
  await summary.click();
  await expect(workDetails.locator(":scope > details")).toHaveAttribute("open", "");
  for (const message of [foldedMessage, foldedPrompt]) {
    await expect(copyButtons(message)).toHaveCount(1);
    await expect(copyButtons(message)).toBeVisible();
  }

  const expectedTarget = testInfo.project.name === "desktop" ? 30 : 40;
  const answerGaps = [];
  for (const message of [finalMessage, inlineMessage, foldedMessage]) {
    await message.scrollIntoViewIfNeeded();
    const geometry = await message.evaluate((element) => {
      // The message draws in its own root, and Copy in its own.
      const header = element.shadowRoot.querySelector(".task-assistant-message-header");
      const time = header.querySelector(":scope > time");
      const button = header
        .querySelector("caffold-copy-value")
        .shadowRoot.querySelector("button");
      const icon = button.querySelector("svg");
      const body = element.shadowRoot.querySelector(".task-assistant-message-body");
      const headerBox = header.getBoundingClientRect();
      const timeBox = time.getBoundingClientRect();
      const buttonBox = button.getBoundingClientRect();
      const iconBox = icon.getBoundingClientRect();
      const bodyBox = body.getBoundingClientRect();
      const center = (box) => box.top + box.height / 2;
      return {
        buttonSize: {
          height: Math.round(buttonBox.height),
          width: Math.round(buttonBox.width),
        },
        headerHeight: Math.round(headerBox.height),
        iconCenterDelta: Math.abs(center(iconBox) - center(headerBox)),
        iconFollowsTime: timeBox.width > 0 && iconBox.left > timeBox.right,
        gap: iconBox.left - timeBox.right,
        iconInsideHeader:
          iconBox.top >= headerBox.top - 0.5 &&
          iconBox.bottom <= headerBox.bottom + 0.5,
        bodyBelowHeader: bodyBox.top >= headerBox.bottom - 0.5,
      };
    });
    expect(geometry.buttonSize).toEqual({
      height: expectedTarget,
      width: expectedTarget,
    });
    expect(geometry.headerHeight).toBeLessThan(expectedTarget);
    expect(geometry.iconInsideHeader).toBe(true);
    expect(geometry.iconCenterDelta).toBeLessThanOrEqual(1);
    expect(geometry.iconFollowsTime).toBe(true);
    expect(geometry.bodyBelowHeader).toBe(true);
    answerGaps.push(geometry.gap);
  }

  // A prompt's header ends at its bubble's side, so Copy mirrors the answer's:
  // just before the time, as far from it, and clear of Sent by an agent.
  for (const prompt of [personPrompt, agentPrompt, foldedPrompt]) {
    await prompt.scrollIntoViewIfNeeded();
    const geometry = await prompt.evaluate((element) => {
      const header = element.shadowRoot.querySelector(".task-user-message-header");
      const time = header.querySelector(":scope > time");
      const sentBy = header.querySelector(".task-user-message-sent-by-agent");
      const button = header
        .querySelector(":scope > caffold-copy-value")
        .shadowRoot.querySelector("button");
      const headerBox = header.getBoundingClientRect();
      const timeBox = time.getBoundingClientRect();
      const buttonBox = button.getBoundingClientRect();
      const iconBox = button.querySelector("svg").getBoundingClientRect();
      const center = (box) => box.top + box.height / 2;
      return {
        buttonSize: {
          height: Math.round(buttonBox.height),
          width: Math.round(buttonBox.width),
        },
        headerHeight: Math.round(headerBox.height),
        iconCenterDelta: Math.abs(center(iconBox) - center(headerBox)),
        iconPrecedesTime: timeBox.width > 0 && iconBox.right < timeBox.left,
        gap: timeBox.left - iconBox.right,
        iconInsideHeader:
          iconBox.top >= headerBox.top - 0.5 &&
          iconBox.bottom <= headerBox.bottom + 0.5,
        clearOfSentBy:
          !sentBy || buttonBox.left >= sentBy.getBoundingClientRect().right - 0.5,
      };
    });
    expect(geometry.buttonSize).toEqual({
      height: expectedTarget,
      width: expectedTarget,
    });
    expect(geometry.headerHeight).toBeLessThan(expectedTarget);
    expect(geometry.iconInsideHeader).toBe(true);
    expect(geometry.iconCenterDelta).toBeLessThanOrEqual(1);
    expect(geometry.iconPrecedesTime).toBe(true);
    expect(geometry.gap).toBeCloseTo(answerGaps[0], 1);
    expect(geometry.clearOfSentBy).toBe(true);
  }

  await finalMessage.scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, testInfo, "task-message-copy-header");
  expect(scenario.pageErrors).toEqual([]);
});

test("offers each message's Copy, the Thinking disclosure, and the conversation's scrolling to the keyboard", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await seedMessageCopyTask(page, "thread_message_copy_hints", {
    activeTurn: true,
  });
  const conversation = page.locator("caffold-task-conversation");
  await expect(conversation.locator(".task-thinking")).toHaveCount(1);
  const copies = async () =>
    (await workspaceTargets(page, "task:thread_message_copy_hints:conversation:"))
      .filter(([, label]) => label === "Copy message")
      .map(([id]) => id);

  await expect.poll(async () =>
    (await workspaceTargets(page, "task:thread_message_copy_hints:conversation:"))
      .map(([, label]) => label),
  ).toEqual(expect.arrayContaining([
    "Copy message",
    expect.stringMatching(/^(?:Expand|Collapse) Thinking$/),
  ]));
  // Every prompt offers its Copy with the messages': the person's and the
  // agent's in the conversation, and the agent's folded into work details.
  await expect.poll(copies).toEqual(expect.arrayContaining([
    "message:item:thread_message_copy_hints:turn_1:message_initial:copy-button:copy",
    "message:item:thread_message_copy_hints:turn_2:agent_prompt:copy-button:copy",
    "work-details:thread_message_copy_hints:turn-work:turn_1:user-message:item:thread_message_copy_hints:turn_1:agent_steer:copy-button:copy",
  ]));
  expect(await copies()).toHaveLength(6);
  await expect.poll(() => conversation.evaluate((element) =>
    element.scrollSurfaceScope().surfaces.map(({ label }) => label)
  )).toEqual(expect.arrayContaining([
    "Conversation",
    expect.stringMatching(/ code block 1$/),
  ]));
  expect(scenario.pageErrors).toEqual([]);
});

test("copies each message's text exactly, showing the outcome on the icon alone, with bounded success and retryable failure", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await seedMessageCopyTask(page, "thread_message_copy");
  const finalMessage = page.locator(
    'caffold-task-assistant-message[data-message-phase="final"]',
  );
  const finalCopy = finalMessage.locator(".copy-value-button");
  const finalStatus = finalMessage.locator(".copy-value-status");
  const personPrompt = page.locator(
    '.task-message[data-message-role="user"] > caffold-task-user-message',
  );
  const personCopy = personPrompt.locator(".copy-value-button");
  const workDetails = page.locator("caffold-task-work-details");
  const foldedMessage = workDetails.locator(
    ".task-work-details-message > caffold-task-assistant-message",
  );
  const foldedCopy = foldedMessage.locator(".copy-value-button");
  const foldedPrompt = workDetails.locator(
    ".task-work-details-message > caffold-task-user-message",
  );
  const foldedPromptCopy = foldedPrompt.locator(".copy-value-button");

  await page.clock.install();
  const pausedAt = await page.evaluate(() => Date.now() + 60_000);
  await page.clock.pauseAt(pausedAt);
  await expect(finalMessage.locator("h2")).toHaveText("Planner review");
  await page.evaluate(async () => (await import("/assets/localization.js")).applyDisplayLocale("ko"));
  // Each message names its Copy, so the name follows the language shown.
  for (const copy of [finalCopy, personCopy, foldedPromptCopy]) {
    await expect(copy).toHaveAttribute("aria-label", "메시지 복사");
    await expect(copy).toHaveAttribute("title", "메시지 복사");
  }
  await expect(finalCopy.locator("svg rect")).toBeVisible();

  // Copying is clipboard-only; a request seen from here on would be its own.
  const requests = [];
  page.on("request", (request) => {
    if (["fetch", "xhr"].includes(request.resourceType())) {
      requests.push(request.url());
    }
  });
  const finalHeader = await headerLayout(finalMessage);
  await finalCopy.focus();
  await page.keyboard.press("Enter");
  await expect(finalCopy).toHaveAccessibleName("복사됨");
  await expect(finalCopy.locator('svg path[d="m20 6-11 11-5-5"]')).toBeVisible();
  // The outcome is the icon's alone: nothing on the header line moves.
  expect(await headerLayout(finalMessage)).toEqual(finalHeader);
  await page.evaluate(async () => (await import("/assets/localization.js")).applyDisplayLocale("en"));
  await expect(finalCopy).toHaveAttribute("aria-label", "Copied");
  await expect(finalCopy).toHaveAttribute("data-copy-state", "copied");
  await expect(finalStatus).toHaveAttribute("role", "status");
  await expect(finalStatus).toHaveAttribute("aria-live", "polite");
  await expect(finalStatus).toHaveText("Copied");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(FINAL_RESPONSE);
  expect(
    await finalCopy.evaluate((button) => button.getRootNode().activeElement === button),
  ).toBe(true);
  expect(requests).toEqual([]);

  // A person's prompt copies the characters it was sent with, down to the line
  // naming the file that went with it.
  const sent = await personPrompt.evaluate(
    (element) => element.shadowRoot.querySelector(".task-user-message-text").textContent,
  );
  expect(sent).toMatch(/\n- \.caffold\/uploads\/20270101-000000-seed\/planner-layout\.png$/);
  await personCopy.click();
  await expect(personCopy).toHaveAttribute("aria-label", "Copied");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(sent);

  const summary = workDetails.locator(":scope > details > summary");
  await summary.scrollIntoViewIfNeeded();
  await summary.click();
  await expect(foldedCopy).toBeVisible();
  await foldedCopy.click();
  await expect(foldedCopy).toHaveAttribute("aria-label", "Copied");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(FOLDED_RESPONSE);

  // A prompt an agent sent copies its Markdown source, here from its Action
  // Hint: the badge at its Copy, since every message's Copy shares the name.
  await foldedPrompt.scrollIntoViewIfNeeded();
  const foldedPromptHeader = await headerLayout(foldedPrompt);
  await waitForActionHintTarget(page, /Copy message$/);
  const dialog = await enterActionHints(page);
  const target = await foldedPromptCopy.boundingBox();
  const code = await dialog
    .getByLabel(/ — Copy message$/)
    .evaluateAll((badges, { x, y, width, height }) => {
      const distance = (badge) => {
        const box = badge.getBoundingClientRect();
        return Math.hypot(
          box.left + box.width / 2 - (x + width / 2),
          box.top + box.height / 2 - (y + height / 2),
        );
      };
      return badges.reduce((near, badge) =>
        distance(badge) < distance(near) ? badge : near,
      ).dataset.actionHintCode;
    }, target);
  await page.keyboard.type(code.toLowerCase());
  await expect(dialog).toBeHidden();
  await expect(foldedPromptCopy).toHaveAttribute("aria-label", "Copied");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(AGENT_PROMPT);
  expect(await headerLayout(foldedPrompt)).toEqual(foldedPromptHeader);

  await expect(finalCopy).toHaveAttribute("aria-label", "Copied");
  await page.clock.fastForward(1_799);
  for (const copy of [finalCopy, personCopy, foldedCopy, foldedPromptCopy]) {
    await expect(copy).toHaveAttribute("aria-label", "Copied");
  }
  await page.clock.fastForward(1);
  for (const copy of [finalCopy, personCopy, foldedCopy, foldedPromptCopy]) {
    await expect(copy).toHaveAttribute("aria-label", "Copy message");
  }
  await expect(finalStatus).toBeEmpty();
  await expect(foldedPrompt.locator(".copy-value-status")).toBeEmpty();

  await page.evaluate(() => {
    window.__messageCopyAttempts = [];
    window.__failNextMessageCopy = true;
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async (text) => {
        window.__messageCopyAttempts.push(text);
        if (window.__failNextMessageCopy) {
          window.__failNextMessageCopy = false;
          throw new Error("fixture clipboard failure");
        }
      },
    });
  });
  const restingHeader = await headerLayout(finalMessage);
  await finalCopy.click();
  await expect(finalCopy).toHaveAttribute(
    "aria-label",
    "Copy failed. Retry copy message",
  );
  await expect(finalCopy).toHaveAttribute("data-copy-state", "failed");
  await expect(finalStatus).toHaveText("Copy failed");
  expect(await headerLayout(finalMessage)).toEqual(restingHeader);
  await expect(finalCopy).toBeEnabled();
  await finalCopy.click();
  await expect(finalCopy).toHaveAttribute("aria-label", "Copied");
  await expect
    .poll(() => page.evaluate(() => window.__messageCopyAttempts))
    .toEqual([FINAL_RESPONSE, FINAL_RESPONSE]);
  await page.clock.fastForward(1_800);
  await expect(finalCopy).toHaveAttribute("aria-label", "Copy message");
  await expect(finalStatus).toBeEmpty();
  expect(scenario.pageErrors).toEqual([]);
});

test("drops a copy of text the message no longer holds", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await seedMessageCopyTask(page, "thread_message_copy_stale");
  await page.evaluate(() => {
    let release;
    window.__pendingMessageCopy = new Promise((resolve) => {
      release = resolve;
    });
    window.__releaseMessageCopy = release;
    window.__messageCopyCalls = [];
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async (text) => {
        window.__messageCopyCalls.push(text);
        await window.__pendingMessageCopy;
      },
    });
    const shell = document.createElement("div");
    shell.style.cssText = "position:fixed;left:-1000px;top:0;width:320px";
    const message = document.createElement("caffold-task-assistant-message");
    message.id = "standalone-message-probe";
    shell.append(message);
    document.body.append(shell);
    message.event = { payload: { text: "older text" } };
  });
  const probe = page.locator("#standalone-message-probe");
  const copy = probe.locator(".copy-value-button");
  const status = probe.locator(".copy-value-status");

  await expect(copy).toHaveAttribute("aria-label", "Copy message");
  // Without an observed time the header holds only Copy, at the same height.
  expect(
    await probe.evaluate((element) => {
      const header = element.shadowRoot.querySelector(".task-assistant-message-header");
      const button = header
        .querySelector("caffold-copy-value")
        .shadowRoot.querySelector("button");
      const headerBox = header.getBoundingClientRect();
      const iconBox = button.querySelector("svg").getBoundingClientRect();
      return {
        buttonHeight: Math.round(button.getBoundingClientRect().height),
        headerHeight: Math.round(headerBox.height),
        iconAtStart: Math.abs(iconBox.left - headerBox.left) <= 0.5,
        timeText: header.querySelector(":scope > time").textContent,
      };
    }),
  ).toEqual({
    buttonHeight: 30,
    headerHeight: 16,
    iconAtStart: true,
    timeText: "",
  });
  await copy.evaluate((button) => button.click());
  await expect(copy).toHaveAttribute("aria-label", "Copying message");
  await expect(copy).toHaveAttribute("aria-disabled", "true");
  await probe.evaluate((message) => {
    message.event = { payload: { text: "current text" } };
  });
  await expect(copy).toHaveAttribute("aria-label", "Copy message");
  await expect(copy).toHaveAttribute("aria-disabled", "false");
  await page.evaluate(async () => {
    window.__releaseMessageCopy();
    await window.__pendingMessageCopy;
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await expect(copy).toHaveAttribute("aria-label", "Copy message");
  await expect(status).toBeEmpty();
  expect(await page.evaluate(() => window.__messageCopyCalls)).toEqual([
    "older text",
  ]);

  await copy.evaluate((button) => button.click());
  await expect(copy).toHaveAttribute("aria-label", "Copied");
  expect(await page.evaluate(() => window.__messageCopyCalls)).toEqual([
    "older text",
    "current text",
  ]);
  expect(scenario.pageErrors).toEqual([]);
});

async function seedMessageCopyTask(page, threadId, { activeTurn = false } = {}) {
  const scenario = await installTaskLoopFixture(page, {
    threadId,
    completedAssistantResponse: FINAL_RESPONSE,
  });
  await scenario.seedCompletedTask();
  // A request another Task sent while the turn ran folds into its work details.
  scenario.events = [
    ...scenario.events,
    scenario.eventRecord(
      "turn_1_agent_prompt",
      "user_message",
      "User prompt",
      {
        turnId: "turn_1",
        itemId: "agent_steer",
        text: AGENT_PROMPT,
        sentByAgent: SENT_BY_AGENT,
      },
      6,
    ),
  ];

  if (activeTurn) {
    scenario.events = [
      ...scenario.events,
      scenario.eventRecord(
        "turn_2_agent_prompt",
        "user_message",
        "User prompt",
        {
          turnId: "turn_2",
          itemId: "agent_prompt",
          text: AGENT_PROMPT,
          sentByAgent: SENT_BY_AGENT,
        },
        19,
      ),
      scenario.eventRecord(
        "turn_2_started",
        "turn_started",
        "Turn started",
        { turnId: "turn_2" },
        20,
      ),
      scenario.eventRecord(
        "turn_2_reasoning",
        "reasoning",
        "Reasoning summary",
        {
          turnId: "turn_2",
          summary: ["Thinking details\n\n```text\nthinking-only\n```"],
        },
        21,
      ),
      scenario.eventRecord(
        "turn_2_commentary",
        "assistant_message",
        "Interim output",
        {
          turnId: "turn_2",
          phase: "progress",
          text: INLINE_RESPONSE,
        },
        22,
      ),
    ];
    scenario.updateTask({
      ...canonicalTaskState("active", {
        turnId: "turn_2",
        latestTurnStatus: "inProgress",
      }),
      lastEventSummary: "Reasoning summary",
    });
  }

  // The fixture carries no observed times; the header draws one only when the
  // event does, and the layout under review is the time with Copy beside it.
  scenario.events = scenario.events.map((event) =>
    ["assistant_message", "user_message"].includes(event.type)
      ? { ...event, observedMs: event.position.anchorMs }
      : event
  );

  await page.goto("/tasks/" + scenario.threadId);
  await expect(
    page.locator(
      'caffold-task-assistant-message[data-message-phase="final"] caffold-task-markdown',
    ),
  ).toHaveAttribute("data-render-state", "markdown");
  return scenario;
}

// Where each item on a message's header line sits within the line.
function headerLayout(message) {
  return message.evaluate((element) => {
    const header = element.shadowRoot.querySelector(
      ".task-assistant-message-header, .task-user-message-header",
    );
    const line = header.getBoundingClientRect();
    return [...header.children].map((item) => {
      const { left, right, top, bottom } = item.getBoundingClientRect();
      return [
        item.localName,
        left - line.left,
        right - line.left,
        top - line.top,
        bottom - line.top,
      ];
    });
  });
}
