import { expect, test } from "@playwright/test";
import {
  activateActionHint,
  enterActionHints,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { waitForDialogMotion } from "../support/dialog-frame.js";
import {
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";
import { textReach } from "../support/text-reach.js";

const taskId = "thread_agent_message";
const senderId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d93";
const requestId = "3f9c2a71-5b0e-4d8a-9c41-7e2b6d0f18a3";
const repliedId = "b81d4e0a-27c3-4f6e-8a95-0c4d3e2f7a61";
const now = 1_767_450_000_000;
const instruction =
  "Caffold moved this Task into its managed worktree. Continue the request below in this directory.";
const RELEASE_NOTES =
  "https://github.com/google-antigravity/antigravity-cli/releases/tag/1.5.28";
// A plan with what a reader of a prompt has to fit: a path with no space to
// break at, a table wider than the bubble, and a command longer than it. Its
// file link is absolute, the one kind Markdown would keep as an address
// without the Task to check it against.
const PLAN_MARKDOWN = [
  "## Plan",
  "",
  "Keep **every bucket** that still reports `remaining_fraction`.",
  "",
  "- Read `caffold/src/agent/antigravity/usage/remaining_fraction_without_quota_information_fixture.json`.",
  `- Fix [usage.rs](/home/agent/caffold/src/agent/antigravity/usage.rs:42) and check the [release notes](${RELEASE_NOTES}).`,
  "",
  "| Case | Expected | Test |",
  "| --- | --- | --- |",
  "| One bucket without a fraction | The other buckets stay | `partial_bucket_without_remaining_fraction_is_skipped_and_logged` |",
  "| Every bucket without a fraction | `windows.is_empty()` error | `report_without_any_remaining_fraction_is_rejected_as_invalid` |",
  "",
  "```sh",
  "cargo test -p caffold --lib agent::antigravity::usage -- --nocapture --test-threads=1 2>&1 | tee /tmp/antigravity-usage-test.log",
  "```",
].join("\n");

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await installEventSourceMock(page, {
    registryKey: "__agentMessageSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
});

test("a message an agent sent is outlined and says so before its time", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await routeSender(page, { state: "active", displayName: "Release check" });
  await openTask(page, [
    ...finishedTurn("turn-1", now, [
      userMessage("prompt", "Hand the release check to its own Task."),
    ]),
    ...finishedTurn("turn-2", now + 60_000, [
      userMessage("reply", "Nothing is missing. Only the #716 description needs one line.", {
        sentByAgent: taskPrompt({ replyTo: repliedId }),
      }),
    ]),
  ]);

  const messages = page.locator(
    '.task-message[data-message-role="user"] > caffold-user-message',
  );
  await expect(messages).toHaveCount(2);
  const person = messages.nth(0);
  const agent = messages.nth(1);
  const sentBy = agent.getByRole("button", { name: "Sent by an agent" });
  await expect(sentBy).toBeVisible();
  await expect(person.getByRole("button", { name: "Sent by an agent" })).toHaveCount(0);

  const look = (message) =>
    message.evaluate((element) => {
      const root = element.shadowRoot;
      const probe = document.createElement("span");
      probe.style.color = "var(--border)";
      root.append(probe);
      const border = getComputedStyle(probe).color;
      probe.remove();
      const bubble = getComputedStyle(root.querySelector(".task-user-message-content"));
      return {
        background: bubble.backgroundColor,
        outline: bubble.boxShadow,
        border,
        header: root.querySelector(".task-user-message-header").getBoundingClientRect().height,
      };
    });
  const personLook = await look(person);
  const agentLook = await look(agent);
  expect(personLook.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(agentLook.background).toBe("rgba(0, 0, 0, 0)");
  expect(agentLook.outline).toBe(`${agentLook.border} 0px 0px 0px 1px inset`);
  // A control-sized label leaves the header line as tall as a person's.
  expect(agentLook.header).toBeCloseTo(personLook.header, 1);

  const label = await agent.evaluate((element) => {
    const root = element.shadowRoot;
    const button = root.querySelector(".task-user-message-sent-by-agent");
    const time = root.querySelector("time").getBoundingClientRect();
    const probe = document.createElement("span");
    probe.style.cssText = "position: absolute; height: var(--interface-control-size)";
    root.append(probe);
    const control = probe.getBoundingClientRect().height;
    probe.remove();
    const box = button.getBoundingClientRect();
    return {
      height: box.height,
      control,
      beforeTime: box.right <= time.left,
      sameLine: Math.abs(box.top + box.height / 2 - (time.top + time.height / 2)) < 1,
      color: getComputedStyle(button).color,
    };
  });
  expect(label).toMatchObject({ beforeTime: true, sameLine: true });
  expect(label.height).toBeCloseTo(label.control, 1);
  // Its box reaches past its text on both sides.
  const reach = await textReach(sentBy);
  expect(reach.left).toBeCloseTo(reach.reach, 1);
  expect(reach.right).toBeCloseTo(reach.reach, 1);
  await captureReviewScreenshot(page, testInfo, "agent-message-conversation");

  const time = await agent.locator("time").textContent();
  await sentBy.click();
  const agentDialog = page.locator("caffold-agent-message-dialog");
  const dialog = agentDialog.locator("caffold-content-dialog > dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("h2")).toHaveText("Message from an agent");
  await expect(dialog.locator(".content-dialog-titles p")).toHaveText("Task reply");
  await expect.poll(() => detailRows(agentDialog)).toEqual([
    ["Sending Task", "Release check"],
    ["Request ID", requestId],
    ["Replies to request ID", repliedId],
    ["Received", time],
  ]);
  await expect(agentDialog.getByRole("link", { name: "Release check" })).toHaveAttribute(
    "href",
    `/tasks/${senderId}`,
  );
  const block = agentDialog.locator("caffold-code-block");
  await expect(block.locator(".code-block-label")).toHaveText("Plain text");
  await expect(block.locator("pre")).toHaveText(taskPrompt({ replyTo: repliedId }).header);

  await waitForDialogMotion(dialog);
  const frame = await dialog.evaluate((element) => {
    const card = element.querySelector(".content-dialog-card");
    return {
      overflow: card.scrollWidth - card.clientWidth,
      height: element.getBoundingClientRect().height,
      greatest: parseFloat(getComputedStyle(element).maxHeight),
    };
  });
  expect(frame.overflow).toBe(0);
  // As tall as the message, short of the most the dialog may be.
  expect(frame.greatest).toBeGreaterThan(frame.height);
  await captureReviewScreenshot(page, testInfo, "agent-message-dialog");

  await page.emulateMedia({ colorScheme: "dark" });
  await captureReviewScreenshot(page, testInfo, "agent-message-dialog-dark");
  await dialog.getByRole("button", { name: "Close message from an agent" }).click();
  await expect(dialog).toBeHidden();
  await expect(sentBy).toBeFocused();
  await captureReviewScreenshot(page, testInfo, "agent-message-conversation-dark");
});

test("a message an agent sent reads as Markdown that stays inside its bubble", { tag: ["@all-viewports", "@webkit"] }, async ({
  page,
}, testInfo) => {
  await openTask(page, [
    ...finishedTurn("turn-1", now, [
      userMessage("prompt", PLAN_MARKDOWN),
      userMessage("steer", PLAN_MARKDOWN, { sentByAgent: taskPrompt() }),
    ]),
    ...finishedTurn("turn-2", now + 60_000, [
      userMessage("request", PLAN_MARKDOWN, { sentByAgent: taskPrompt() }),
    ]),
    ...finishedTurn("turn-3", now + 120_000, [
      userMessage("reply", "Done. `cargo test` passes.", {
        sentByAgent: taskPrompt({ replyTo: repliedId }),
      }),
    ]),
  ]);

  const messages = page.locator(
    '.task-message[data-message-role="user"] > caffold-user-message',
  );
  await expect(messages).toHaveCount(3);
  const [person, agent, reply] = [messages.nth(0), messages.nth(1), messages.nth(2)];
  const markdown = agent.locator("caffold-markdown");
  await expect(markdown).toHaveAttribute("data-render-state", "markdown");
  await expect(reply.locator("caffold-markdown")).toHaveAttribute(
    "data-render-state",
    "markdown",
  );

  await expect(person.locator("caffold-markdown")).toHaveCount(0);
  await expect(person.locator(".task-user-message-text")).toHaveText(PLAN_MARKDOWN);

  await expect(markdown.locator("h2")).toHaveText("Plan");
  await expect(markdown.locator("strong")).toHaveText("every bucket");
  await expect(markdown.locator("li")).toHaveCount(2);
  await expect(markdown.locator("table tr")).toHaveCount(3);
  const block = markdown.locator("caffold-code-block");
  await expect(block.locator(".code-block-label")).toHaveText("sh");
  await expect(block.getByRole("button", { name: "Wrap code lines" })).toBeVisible();
  await expect(block.getByRole("button", { name: "Copy code" })).toBeVisible();
  const notes = markdown.getByRole("link", { name: "release notes" });
  await expect(notes).toHaveAttribute("href", RELEASE_NOTES);
  await expect(notes).toHaveAttribute("target", "_blank");
  // The server resolves no file link in a prompt, so the file's link is its text.
  await expect(markdown.locator("li").nth(1)).toContainText("Fix usage.rs and check");
  await expect(markdown.getByRole("link", { name: "usage.rs" })).toHaveCount(0);

  await page.locator("caffold-work-details > details > summary").first().click();
  const folded = page.locator("caffold-work-details caffold-user-message");
  await expect(folded.locator("caffold-markdown")).toHaveAttribute(
    "data-render-state",
    "markdown",
  );

  const layout = await page.evaluate(
    ([agentHost, replyHost, foldedHost, scroller]) => {
      const box = (element) => element.getBoundingClientRect();
      const within = (rect, bounds) =>
        rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
      const bubble = (host) => host.shadowRoot.querySelector(".task-user-message-content");

      const body = agentHost.shadowRoot
        .querySelector("caffold-markdown")
        .shadowRoot.querySelector(".markdown-body");
      const code = body.querySelector("caffold-code-block").shadowRoot.querySelector("pre");
      const table = body.querySelector(".markdown-table-scroll");
      const path = [...body.querySelectorAll("code")].find((element) =>
        element.textContent.endsWith("_fixture.json"),
      );

      const host = box(agentHost);
      const outer = box(bubble(agentHost));
      const style = getComputedStyle(bubble(agentHost));
      const inner = {
        left: outer.left + Number.parseFloat(style.paddingLeft),
        right: outer.right - Number.parseFloat(style.paddingRight),
      };
      const inside = (element) => {
        const rect = box(element);
        return rect.left >= inner.left - 1 && rect.right <= inner.right + 1;
      };

      return {
        withinHost: within(outer, host),
        foldedWithinHost: within(box(bubble(foldedHost)), box(foldedHost)),
        noSideScroll: scroller.scrollWidth <= scroller.clientWidth,
        narrowerThanHost: outer.width < host.width - 1,
        replyNarrower: box(bubble(replyHost)).width < outer.width - 1,
        codeInside: inside(code),
        codeScrolls: code.scrollWidth > code.clientWidth + 1,
        tableInside: inside(table),
        tableScrolls: table.scrollWidth > table.clientWidth + 1,
        pathInside: [...path.getClientRects()].every((rect) =>
          rect.left >= inner.left - 1 && rect.right <= inner.right + 1,
        ),
      };
    },
    await Promise.all([
      agent.elementHandle(),
      reply.elementHandle(),
      folded.elementHandle(),
      page.locator(".task-conversation-scroll").elementHandle(),
    ]),
  );
  expect(layout).toEqual({
    withinHost: true,
    foldedWithinHost: true,
    noSideScroll: true,
    narrowerThanHost: true,
    replyNarrower: true,
    codeInside: true,
    codeScrolls: true,
    tableInside: true,
    tableScrolls: true,
    pathInside: true,
  });

  await agent.scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, testInfo, "agent-message-markdown");
  await page.emulateMedia({ colorScheme: "dark" });
  await captureReviewScreenshot(page, testInfo, "agent-message-markdown-dark");
});

test("a message an agent steered in with folds into work details and opens by keyboard", { tag: "@server-steady" }, async ({
  page,
}) => {
  const lookups = await routeSender(page, { state: "archived", displayName: "Release check" });
  await openTask(page, [
    ...finishedTurn("turn-1", now, [
      userMessage("prompt", "Check the release."),
      userMessage("steer", "Also check the changelog.", { sentByAgent: taskPrompt() }),
    ]),
  ]);

  await page.locator("caffold-work-details > details > summary").click();
  const folded = page.locator("caffold-work-details caffold-user-message");
  await expect(folded).toHaveCount(1);
  await expect(folded.getByRole("button", { name: "Sent by an agent" })).toBeVisible();
  await expect(folded.locator("caffold-markdown")).toHaveText("Also check the changelog.");

  await activateActionHint(page, "Sent by an agent");
  const agentDialog = page.locator("caffold-agent-message-dialog");
  const dialog = agentDialog.locator("caffold-content-dialog > dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".content-dialog-titles p")).toHaveText("Task request");
  await expect.poll(() => detailRows(agentDialog)).toEqual([
    ["Sending Task", "Release check (archived)"],
    ["Request ID", requestId],
    ["Received", await folded.locator("time").textContent()],
  ]);
  await expect(agentDialog.getByRole("link")).toHaveCount(0);
  expect(lookups).toEqual([senderId]);
});

test("a folded message an agent sent offers its code block to Scroll and Action Hints", { tag: "@server-steady" }, async ({
  page,
}) => {
  await openTask(page, [
    ...finishedTurn("turn-1", now, [
      userMessage("prompt", "Check the release."),
      userMessage("steer", PLAN_MARKDOWN, { sentByAgent: taskPrompt() }),
    ]),
  ]);

  await page.locator("caffold-work-details > details > summary").click();
  const folded = page.locator("caffold-work-details caffold-user-message");
  await expect(folded.locator("caffold-markdown")).toHaveAttribute(
    "data-render-state",
    "markdown",
  );
  const block = folded.locator("caffold-code-block");
  const code = block.locator("pre");
  await expect.poll(() => code.evaluate(
    (element) => element.scrollWidth > element.clientWidth + 1,
  )).toBe(true);

  const selector = page.locator("caffold-scroll-surface-selector > dialog:modal");
  const hud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("s");
  await selector.getByLabel(/^[A-Z]+ — sh code block 1$/).click();
  await expect(hud).toContainText("Scroll: sh code block 1");
  await page.keyboard.press("l");
  await expect.poll(() => code.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(hud).toBeHidden();

  await expect(block).toHaveAttribute("data-code-wrap", "off");
  await activateActionHint(page, "Wrap code lines");
  await expect(block).toHaveAttribute("data-code-wrap", "on");
});

test("the sending Task opens from the dialog, which closes as that Task does", { tag: "@server-steady" }, async ({
  page,
}) => {
  await routeSender(page, { state: "active", displayName: "Release check" });
  await page.route(new RegExp(`/api/tasks/${senderId}(?:\\?|$)`), (route) =>
    route.fulfill({
      json: taskDetail({ ...completedTask(), id: senderId, taskId: senderId }, [], 1),
    }),
  );
  await openTask(page, [
    ...finishedTurn("turn-1", now, [
      userMessage("reply", "Version 4.7", { sentByAgent: taskPrompt({ replyTo: repliedId }) }),
    ]),
  ]);

  await page.getByRole("button", { name: "Sent by an agent" }).click();
  const agentDialog = page.locator("caffold-agent-message-dialog");
  const dialog = agentDialog.locator("caffold-content-dialog > dialog");
  await agentDialog.getByRole("link", { name: "Release check" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${senderId}$`));
  await expect(dialog).toBeHidden();
});

test("Caffold moving a Task into its worktree gives the instruction and asks for no sender", { tag: "@server-steady" }, async ({
  page,
}) => {
  const lookups = await routeSender(page, { state: "deleted" });
  const header = [
    "```caffold",
    'type = "worktree-continuation"',
    `instruction = "${instruction}"`,
    "```",
  ].join("\n");
  await openTask(page, [
    ...finishedTurn("turn-1", now, [userMessage("prompt", "Isolate this Task first.")]),
    ...finishedTurn("turn-2", now + 60_000, [
      userMessage("continue", "Write the plan.", {
        sentByAgent: { type: "worktree-continuation", instruction, header },
      }),
    ]),
  ]);

  await page.getByRole("button", { name: "Sent by an agent" }).click();
  const agentDialog = page.locator("caffold-agent-message-dialog");
  await expect(agentDialog.locator(".content-dialog-titles p")).toHaveText(
    "Worktree continuation",
  );
  const rows = await detailRows(agentDialog);
  expect(rows.map(([name]) => name)).toEqual(["Instruction", "Received"]);
  expect(rows[0][1]).toBe(instruction);
  await expect(agentDialog.locator("caffold-code-block pre")).toHaveText(header);
  expect(lookups).toEqual([]);
});

test(
  "browser input result uses the display language and retains the exact agent prompt",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, testInfo) => {
    const header = [
      "```caffold",
      'type = "browser-secret-result"',
      `requestId = "${requestId}"`,
      'status = "applied"',
      "```",
    ].join("\n");
    const body =
      "Caffold applied the requested input. Check the original tab and continue.";

    await page.route("**/api/server/settings", (route) =>
      route.fulfill({
        json: {
          name: "Caffold",
          icon: "default",
          icons: [],
          displayLocale: "ko",
        },
      }),
    );

    await openTask(
      page,
      finishedTurn("turn-1", now, [
        userMessage("browser-result", body, {
          sentByAgent: {
            type: "browser-secret-result",
            requestId,
            status: "applied",
            header,
          },
        }),
      ]),
    );

    const row = page
      .locator("caffold-user-message")
      .filter({ hasText: "Caffold가 사이트에 비밀번호를 입력했습니다." });
    await expect(row).toBeVisible();
    await captureReviewScreenshot(page, testInfo, "browser-result");

    await row.locator(".task-user-message-sent-by-agent").click();
    const dialog = page.locator("caffold-agent-message-dialog");
    await expect(dialog.locator("caffold-code-block pre")).toHaveText(
      header + "\n\n" + body,
    );
    await captureReviewScreenshot(page, testInfo, "browser-original");
  },
);

test("the same four browser input receipts follow the display language", { tag: "@server-changes" }, async ({ page }) => {
  let displayLocale = "ko";
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({
      json: { name: "Caffold", icon: "default", icons: [], displayLocale },
    }),
  );

  const result = (status, body) => {
    const header = [
      "```caffold",
      'type = "browser-secret-result"',
      `requestId = "${requestId}"`,
      `status = "${status}"`,
      "```",
    ].join("\n");
    return userMessage(status, body, {
      sentByAgent: { type: "browser-secret-result", requestId, status, header },
    });
  };

  const events = finishedTurn("browser-input", now, [
    result(
      "applied",
      "Caffold applied the requested input. Check the original tab and continue.",
    ),
    result(
      "failed",
      "Caffold could not apply the requested input. Check the original tab before requesting it again.",
    ),
    result(
      "expired",
      "The browser input request expired. Check the original tab before requesting input again.",
    ),
    result(
      "incomplete",
      "The browser input may have been partially applied. Inspect the original tab before continuing.",
    ),
  ]);

  await openTask(page, events);
  // Only the first receipt opens the turn. The rest are in its work details.
  const summary = page.locator("caffold-work-details > details > summary");
  const messages = page.locator("caffold-user-message:visible");
  await summary.click();
  await expect(
    messages.filter({ hasText: "Caffold가 사이트에 비밀번호를 입력했습니다." }),
  ).toHaveCount(1);
  await expect(
    messages.filter({ hasText: "Caffold가 비밀번호를 입력하지 못했습니다." }),
  ).toHaveCount(1);
  await expect(
    messages.filter({ hasText: "비밀번호 입력 요청이 만료되었습니다." }),
  ).toHaveCount(1);
  await expect(
    messages.filter({
      hasText:
        "비밀번호 입력이 중단되었습니다. 계속하기 전에 사이트를 확인하세요.",
    }),
  ).toHaveCount(1);

  displayLocale = "en";
  await page.reload();
  await emitTaskDetailBootstrap(page, taskDetail(completedTask(), events, 1));
  await summary.click();
  await expect(
    messages.filter({ hasText: "Caffold entered the password on the site." }),
  ).toHaveCount(1);
  await expect(
    messages.filter({ hasText: "Caffold could not enter the password." }),
  ).toHaveCount(1);
  await expect(
    messages.filter({ hasText: "The password request has expired." }),
  ).toHaveCount(1);
  await expect(
    messages.filter({
      hasText:
        "Password entry was interrupted. Check the site before continuing.",
    }),
  ).toHaveCount(1);
});

test("a turn that only acknowledged a Task's notice folds into one row that opens in place", { tag: ["@all-viewports", "@webkit"] }, async ({
  page,
}, testInfo) => {
  await openTask(page, [
    ...finishedTurn("turn-1", now, [notice()], "The build broke, so I opened #12."),
    ...finishedTurn("turn-2", now + 60_000, [notice()], "[ACK]"),
    ...finishedTurn("turn-3", now + 120_000, [notice()], "The release is out."),
  ]);

  const row = page.locator(".task-acknowledged-turn");
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("data-turn-id", "turn-2");
  await expect(row.locator(".task-acknowledged-turn-title")).toHaveText(
    "Task update from Caffold",
  );
  await expect(page.locator("caffold-user-message")).toHaveCount(2);
  const toggle = row.getByRole("button", { name: "Task update from Caffold" });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await captureReviewScreenshot(page, testInfo, "acknowledged-turn-folded");

  // The toggle is the row: it holds the label and the time, which stay at the
  // conversation's edge while its box reaches past them on both sides.
  await expect(toggle.locator(".task-acknowledged-turn-title")).toHaveCount(1);
  await expect(toggle.locator("time")).toHaveCount(1);
  const reach = await textReach(toggle);
  const listLeft = await row.evaluate(
    (element) => element.parentElement.getBoundingClientRect().left,
  );
  expect(reach.shownLeft).toBeCloseTo(listLeft, 1);
  expect(reach.left).toBeCloseTo(reach.reach, 1);
  expect(reach.right).toBeCloseTo(reach.reach, 1);

  // A click anywhere on the row opens it, here just past its time.
  const box = await toggle.boundingBox();
  await toggle.click({ position: { x: box.width - 2, y: box.height / 2 } });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(await followingRows(row, 3)).toEqual([
    "turn-2:notice",
    "work:turn-2",
    "turn-2:answer",
  ]);
  // Markdown draws the answer, so its brackets do not show.
  await expect(page.locator('[data-event-id="turn-2:answer"] caffold-markdown')).toHaveText("ACK");
  await expect(row.locator("time")).toHaveText(
    await page.locator('[data-event-id="turn-2:notice"] time').textContent(),
  );
  await captureReviewScreenshot(page, testInfo, "acknowledged-turn-expanded");

  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();
  expect(await followingRows(row, 1)).toEqual(["turn-3:notice"]);
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toBeFocused();
});

test("a folded row opened at the end of the conversation stays where it was", { tag: ["@server-steady", "@webkit"] }, async ({
  page,
}) => {
  const long = (label) => `${label}\n\n${`${label} keeps the page tall. `.repeat(30)}`;
  await openTask(page, [
    ...finishedTurn("turn-1", now, [userMessage("prompt", long("Step 1"))], long("Answer 1")),
    ...finishedTurn("turn-2", now + 60_000, [notice()], "[ACK]"),
    ...finishedTurn("turn-3", now + 120_000, [userMessage("prompt", "Anything else?")], "No."),
  ]);
  const row = page.locator(".task-acknowledged-turn");
  const toggle = row.getByRole("button", { name: "Task update from Caffold" });
  const top = () => row.evaluate((element) => element.getBoundingClientRect().top);

  // Each press keeps the row where it was pressed; WebKit scrolls by whole
  // pixels, so each press may round once.
  const closed = await top();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator('[data-event-id="turn-2:answer"] caffold-markdown')).toHaveText("ACK");
  await expect.poll(async () => Math.abs((await top()) - closed)).toBeLessThan(1);

  const opened = await top();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => Math.abs((await top()) - opened)).toBeLessThan(1);
});

test("an acknowledged direct message and schedule fold under their header's label, one row after another", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await openTask(page, [
    ...finishedTurn(
      "turn-1",
      now,
      [userMessage("request", "Board issue 01a27ee9 moved to Review.\n\nNothing else changed.", { sentByAgent: taskPrompt() })],
      "[ACK]",
    ),
    ...finishedTurn(
      "turn-2",
      now + 60_000,
      [userMessage("schedule", "Check the nightly release.", { sentByAgent: schedulePrompt() })],
      "[ACK]",
    ),
  ]);

  await expect(page.locator(".task-acknowledged-turn-title")).toHaveText([
    "Sent by an agent",
    "Caffold scheduled prompt",
  ]);

  const rows = await page.locator(".task-acknowledged-turn").evaluateAll((rows) =>
    rows.map((row) => {
      const box = row.getBoundingClientRect();
      const time = row.querySelector("time").getBoundingClientRect();
      const list = row.parentElement.getBoundingClientRect();
      return {
        top: box.top,
        bottom: box.bottom,
        timeShown: time.width > 0 && time.right <= list.right + 0.5,
      };
    }),
  );
  expect(rows.map(({ timeShown }) => timeShown)).toEqual([true, true]);
  // The second row starts where the first ends; each row's height spaces them.
  expect(Math.abs(rows[1].top - rows[0].bottom)).toBeLessThan(1);
  await captureReviewScreenshot(page, testInfo, "acknowledged-turn-sources");
});

test("a turn acknowledged live folds as it does reloaded", { tag: "@server-changes" }, async ({ page }) => {
  const history = finishedTurn("turn-1", now, [userMessage("prompt", "Watch the board.")]);
  await openTask(page, history);
  const acknowledged = finishedTurn("turn-2", now + 60_000, [notice()], "[ACK]");

  for (const [index, event] of acknowledged.entries()) {
    await page.evaluate(
      (update) => window.__caffoldTaskSse.source(update.taskId).emit("task-event", update),
      { taskId, revision: index + 2, eventRevision: index + 2, event },
    );
  }

  const row = page.locator(".task-acknowledged-turn");
  await expect(row).toHaveCount(1);
  const liveKey = await row.getAttribute("data-conversation-entry-key");

  // The Task's detail route answers from this history.
  history.push(...acknowledged);
  await page.reload();
  await emitTaskDetailBootstrap(page, taskDetail(completedTask(), history, 1));
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("data-conversation-entry-key", liveKey);
});

test("the acknowledged row being read stays put as older history and a new turn arrive", { tag: ["@server-changes", "@webkit"] }, async ({
  page,
}) => {
  const long = (label) => `${label}\n\n${`${label} keeps the page tall. `.repeat(30)}`;
  const older = finishedTurn("turn-1", now, [userMessage("prompt", long("Older step"))], long("Older answer"));
  const latest = [
    ...finishedTurn("turn-2", now + 60_000, [notice()], "[ACK]"),
    ...[3, 4, 5].flatMap((step) =>
      finishedTurn(
        `turn-${step}`,
        now + step * 60_000,
        [userMessage("prompt", long(`Step ${step}`))],
        long(`Answer ${step}`),
      ),
    ),
  ];
  const task = completedTask();
  const latestDetail = { ...taskDetail(task, latest, 1), eventsPage: { nextCursor: "older" } };
  const olderStarted = Promise.withResolvers();
  const olderResponse = Promise.withResolvers();
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${taskId}(?:\\?|$)`), async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (cursor !== "older") return route.fulfill({ json: latestDetail });
    olderStarted.resolve();
    await olderResponse.promise;
    return route.fulfill({
      json: {
        ...taskDetail(task, older, 2),
        eventsRange: { from: older[0].position, to: older.at(-1).position },
      },
    });
  });
  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, latestDetail);
  const rows = page.locator(".task-acknowledged-turn");
  const row = page.locator('.task-acknowledged-turn[data-turn-id="turn-2"]');
  await expect(rows).toHaveCount(1);

  const offset = () =>
    row.evaluate(
      (element) =>
        element.getBoundingClientRect().top -
        element.closest(".task-conversation-scroll").getBoundingClientRect().top,
    );

  await page.locator(".task-conversation-scroll").evaluate((scroller) => {
    scroller.scrollTop = -scroller.scrollHeight;
    scroller.dispatchEvent(new Event("scroll"));
  });
  await olderStarted.promise;
  const read = await offset();
  olderResponse.resolve();
  await expect(page.locator('[data-event-id="turn-1:prompt"]')).toBeAttached();
  await expect.poll(async () => Math.abs((await offset()) - read)).toBeLessThan(1);

  const next = finishedTurn("turn-6", now + 600_000, [notice()], "[ACK]");
  for (const [index, event] of next.entries()) {
    await page.evaluate(
      (update) => window.__caffoldTaskSse.source(update.taskId).emit("task-event", update),
      { taskId, revision: index + 3, eventRevision: index + 3, event },
    );
  }
  await expect(rows).toHaveCount(2);
  await expect.poll(async () => Math.abs((await offset()) - read)).toBeLessThan(1);
});

test("a folded row reads in the display language and opens from Action Hints", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({
      json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ko" },
    }),
  );
  await openTask(page, [
    ...finishedTurn("turn-1", now, [notice()], "[ACK]"),
    ...finishedTurn(
      "turn-2",
      now + 60_000,
      [userMessage("request", "Board updated.", { sentByAgent: taskPrompt() })],
      "[ACK]",
    ),
    ...finishedTurn(
      "turn-3",
      now + 120_000,
      [userMessage("schedule", "Check the nightly release.", { sentByAgent: schedulePrompt() })],
      "[ACK]",
    ),
  ]);

  await expect(page.locator(".task-acknowledged-turn-title")).toHaveText([
    "Caffold 작업 알림",
    "에이전트가 보냄",
    "Caffold 예약 요청",
  ]);

  const toggle = page
    .locator(".task-acknowledged-turn")
    .getByRole("button", { name: "Caffold 예약 요청" });
  // The row starts with its chevron, so the badge covers the chevron and
  // leaves the label clear.
  const hintDialog = await enterActionHints(page);
  const [badgeBox, chevronBox] = await Promise.all([
    hintDialog.getByLabel("펼치기 Caffold 예약 요청").boundingBox(),
    toggle.locator(".task-acknowledged-turn-chevron").boundingBox(),
  ]);
  const center = (box) => [box.x + box.width / 2, box.y + box.height / 2];
  const [badgeX, badgeY] = center(badgeBox);
  const [chevronX, chevronY] = center(chevronBox);
  expect(Math.abs(badgeX - chevronX)).toBeLessThanOrEqual(1);
  expect(Math.abs(badgeY - chevronY)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");

  await activateActionHint(page, "펼치기 Caffold 예약 요청");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await activateActionHint(page, "접기 Caffold 예약 요청");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
});

// What follows a row in the conversation, by event, or by turn for its work.
function followingRows(row, count) {
  return row.evaluate((element, count) => {
    const keys = [];
    for (let next = element.nextElementSibling; next && keys.length < count; next = next.nextElementSibling) {
      keys.push(next.dataset.eventId ?? `work:${next.dataset.turnId}`);
    }
    return keys;
  }, count);
}

function notice() {
  return userMessage("notice", "Bot board finished a turn.", {
    sentByAgent: {
      type: "task-turn-event",
      taskId: senderId,
      title: "Bot board",
      taskPath: `/tasks/${senderId}`,
      kind: "completed",
      header: [
        "```caffold",
        'type = "task-turn-event"',
        `taskId = "${senderId}"`,
        'kind = "completed"',
        "```",
      ].join("\n"),
    },
  });
}

function schedulePrompt() {
  return {
    type: "schedule-prompt",
    scheduleId: "nightly-release",
    name: "Nightly release",
    scheduledAt: "2026-01-03T21:00:00Z",
    attemptedAt: "2026-01-03T21:00:01Z",
    timeZone: "UTC",
    header: [
      "```caffold",
      'type = "schedule-prompt"',
      'scheduleId = "nightly-release"',
      "```",
    ].join("\n"),
  };
}

function taskPrompt({ replyTo } = {}) {
  const header = [
    "```caffold",
    'type = "task-prompt"',
    `fromTaskId = "${senderId}"`,
    `requestId = "${requestId}"`,
    ...(replyTo ? [`replyTo = "${replyTo}"`] : []),
    "```",
  ].join("\n");
  return {
    type: "task-prompt",
    fromTaskId: senderId,
    requestId,
    ...(replyTo ? { replyTo } : {}),
    header,
  };
}

function userMessage(itemId, text, payload = {}) {
  return { type: "user_message", itemId, text, ...payload };
}

// A finished turn: the messages it was given, then a command, the answer, and
// its end, each with the time Caffold saw it.
function finishedTurn(turnId, anchorMs, messages, answer = "Done.") {
  const event = (id, type, offset, payload) => ({
    id: `${turnId}:${id}`,
    taskId,
    type,
    summary: type.replaceAll("_", " "),
    payload: { turnId, ...payload },
    position: { anchorMs: anchorMs + offset, index: 0 },
    observedMs: anchorMs + offset,
  });

  return [
    ...messages.map(({ type, ...payload }, index) =>
      event(payload.itemId, type, (index + 1) * 1_000, payload),
    ),
    event("command", "command_execution", 10_000, {
      itemId: "command",
      command: "git status",
      cwd: "src",
      status: "completed",
      exitCode: 0,
      durationMs: 400,
    }),
    event("answer", "assistant_message", 20_000, {
      itemId: "answer",
      phase: "final",
      text: answer,
    }),
    event("completed", "turn_completed", 30_000, { status: "completed" }),
  ];
}

// Answers what the dialog asks about the sending Task, keeping each ID asked.
async function routeSender(page, reference) {
  const lookups = [];
  await page.route(/\/api\/tasks\/[^/]+\/reference$/, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]);
    lookups.push(id);
    route.fulfill({ json: { taskId: id, ...reference } });
  });
  return lookups;
}

function completedTask() {
  return {
    id: taskId,
    taskId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Agent messages",
    preview: "Messages between Tasks",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Done.",
    unseen: false,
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

async function openTask(page, events) {
  const task = completedTask();
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${taskId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, events, 1) }),
  );
  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, events, 1));
}

async function detailRows(agentDialog) {
  return agentDialog
    .locator(".task-agent-message-dialog-details > div")
    .evaluateAll((rows) =>
      rows.map((row) => [
        row.querySelector("dt").textContent.trim(),
        row.querySelector("dd").textContent.trim(),
      ]),
    );
}

test("a message sent by a bot opens its public bot address", { tag: "@server-steady" }, async ({ page }) => {
  const lookups = await routeSender(page, { state: "deleted" });
  const sentByAgent = {
    type: "task-prompt",
    fromBotId: senderId,
    requestId,
    header: taskPrompt().header.replace("fromTaskId", "fromBotId"),
  };
  await page.route("**/api/bots", (route) => route.fulfill({ json: [] }));
  await openTask(page, finishedTurn("turn-1", now, [
    userMessage("request", "Check the version", { sentByAgent }),
  ]));

  await page.getByRole("button", { name: "Sent by an agent" }).click();
  const dialog = page.locator("caffold-agent-message-dialog");
  await expect(dialog).toContainText("Sending bot");
  await dialog.getByRole("link", { name: senderId }).click();
  await expect(page).toHaveURL(`/bots/${senderId}`);
  await expect(
    page
      .locator("caffold-bot-detail")
      .getByRole("status")
      .getByRole("heading", { level: 3, name: "Bot not found", exact: true }),
  ).toBeVisible();
  expect(lookups).toEqual([]);
});
