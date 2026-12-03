import { expect, test } from "@playwright/test";
import { elementHandles } from "../support/element-handles.js";
import { focusLook } from "../support/focus-look.js";
import {
  activateActionHint,
  enterActionHints,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import {
  installTaskApiFixture,
  taskDetailFixture,
} from "../support/task-api-fixture.js";
import {
  activeListTask,
  activeTaskProjection,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
} from "../support/task-fixtures.js";
import { installTaskReviewFixture } from "../support/task-review-fixture.js";
import { openCompletedTaskForReview } from "../support/task-review-test.js";

// These tests use the backend's real terminals: a shell on a PTY and its
// WebSocket. Every test, in every project and repetition, names its own Task
// or Section so no two share a terminal, and kills it at the end. A test that
// only looks at the terminal screen, not the shell behind it, answers the
// terminal's requests itself instead.

test.afterEach(async ({ request, baseURL }, testInfo) => {
  for (const subject of testInfo.annotations
    .filter(({ type }) => type === "terminal")
    .map(({ description }) => description)) {
    await request.delete(`/api/terminal?${subject}`, {
      headers: { origin: baseURL },
    });
  }
});

test("the header button opens the Task's terminal and returns to the conversation", { tag: "@server-steady" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("header");
  await openTask(page, threadId);
  const button = terminalButton(page);
  const historyLength = await page.evaluate(() => history.length);

  await button.click();

  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}/terminal$`));
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expectLive(page);
  await expectPrompt(page);
  await expect(terminalInput(page)).toBeFocused();
  await page.keyboard.type("echo caffold-$((20 + 3))");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("caffold-23");

  await button.click();

  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}$`));
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await expect(page.locator("caffold-terminal-page")).toBeHidden();
  // Terminal and conversation are different screens, so each move adds an
  // entry and Back returns to the terminal.
  expect(await page.evaluate(() => history.length)).toBe(historyLength + 2);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}/terminal$`));
});

test("an open terminal relabels its input and special keys without replacing the shell", { tag: "@phone" }, async ({ page }) => {
  let displayLocale = "en";
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale },
  }));
  const threadId = terminalTaskId("display-language");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  const input = terminalInput(page);
  const keys = page.locator("caffold-terminal-special-keys");
  await expect(input).toHaveAccessibleName("Terminal input");
  await expect(keys).toHaveAccessibleName("Special keys");
  await input.focus();
  await page.keyboard.type("printf 'Original-42\\n'");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("Original-42");

  displayLocale = "ko";
  await page.evaluate((threadId) => {
    const gateway = window.__caffoldTaskSse;
    gateway.nativeEmit(gateway.source(threadId).physical, "display-locale-changed", {});
  }, threadId);
  await expect(input).toHaveAccessibleName("터미널 입력");
  await expect(keys).toHaveAccessibleName("특수 키");
  await expect(keys.getByRole("button", { name: "컨트롤 키" })).toHaveText("Ctrl");
  await expect(terminalRows(page)).toContainText("Original-42");
  await expect(input).toBeFocused();
});

test("a terminal screen opened by link resumes the running shell with its output", { tag: "@server-changes" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("resume");
  await openTask(page, threadId, "/terminal");
  const terminal = page.locator("caffold-terminal-page");

  await expect(terminal).toHaveAttribute("data-terminal-node", "empty");
  await expect(terminal.getByText("No terminal is running here.")).toBeVisible();
  await terminal.getByRole("button", { name: "Open terminal" }).click();
  await expectLive(page);
  await expectPrompt(page);
  await page.keyboard.type("echo before-$((1 + 1)); printf 'caf\\033[1;32mgreen\\033[0m\\n'");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("before-2");
  await expect(terminalRows(page)).toContainText("cafgreen");

  await page.reload();
  await emitTaskDetailBootstrap(page, terminalDetail(threadId));

  await expectLive(page);
  await expect(terminalRows(page)).toContainText("before-2");
  const green = terminalRows(page).getByText("green", { exact: true });
  await expect(green).toBeVisible();
  // A resumed screen does not take focus from wherever the person was.
  await expect(terminalInput(page)).not.toBeFocused();
});

test("Ctrl+` and ⌘J move in and out of the terminal even with keyboard navigation off", { tag: "@server-steady" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("keyboard");
  await page.addInitScript(() => {
    localStorage.setItem("caffold:settings", JSON.stringify({ actionHintsEnabled: false }));
  });
  await openTask(page, threadId);
  const composer = page.locator("caffold-task-detail textarea").first();
  await composer.click();

  await page.keyboard.press("Control+Backquote");

  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}/terminal$`));
  await expectLive(page);
  await expectPrompt(page);
  await expect(terminalInput(page)).toBeFocused();
  // Escape belongs to the program running in the terminal.
  await page.keyboard.type("cat -v");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("^[");
  await expect(terminalInput(page)).toBeFocused();
  await page.keyboard.press("Control+C");

  await page.keyboard.press("Control+Backquote");

  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}$`));
  await expect(page.locator("caffold-terminal-page")).toBeHidden();

  // ⌘J does the same on Apple keyboards.
  await composer.click();
  await page.keyboard.press("Meta+KeyJ");
  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}/terminal$`));
  await expectLive(page);
  await expect(terminalInput(page)).toBeFocused();
  await page.keyboard.press("Meta+KeyJ");
  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}$`));
});

test("the terminal takes the full width, and the side panel keys never reach its shell", { tag: "@desktop" }, async ({
  page,
}, testInfo) => {
  const threadId = terminalTaskId("side-pane-keys");
  await openTask(page, threadId);
  const navigator = page.locator(".task-workspace-master-pane");
  const toggle = page.locator(".task-workspace-side-pane-toggle");
  await expect(navigator).toBeVisible();
  await expect(toggle).toBeEnabled();

  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  // Like the code surfaces, the terminal leaves out the Task list, and it has
  // no side pane of its own for the corner toggle to open.
  await expect(navigator).toBeHidden();
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeDisabled();
  const edges = await page.evaluate(([workspace, terminal]) => ({
    workspace: workspace.getBoundingClientRect().left,
    terminal: terminal.getBoundingClientRect().left,
  }), await elementHandles(page, ["caffold-task-workspace", "caffold-terminal-page"]));
  expect(edges.terminal).toBeCloseTo(edges.workspace, 1);
  await captureReviewScreenshot(page, testInfo, "terminal-full-width");

  await page.keyboard.type("cat -v");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Meta+KeyB");
  await page.keyboard.press("Control+Shift+KeyB");
  await expect(toggle).toBeDisabled();
  await expect(terminalInput(page)).toBeFocused();

  // cat shows a Ctrl+B it receives as ^B; neither combination sent one, and
  // the shell's own Ctrl+B still arrives.
  await page.keyboard.type("before");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("beforebefore");
  await expect(terminalRows(page)).not.toContainText("^B");
  await page.keyboard.press("Control+KeyB");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("^B");
  await page.keyboard.press("Control+C");

  await page.keyboard.press("Meta+KeyJ");
  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}$`));
  await expect(navigator).toBeVisible();
  await expect(toggle).toBeEnabled();
});

test("a terminal that ends goes back to the screen before it and hands focus to the Detail pane", { tag: "@server-steady" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("ended");
  await openTask(page, threadId);
  const terminal = page.locator("caffold-terminal-page");
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);

  await page.keyboard.type("exit");
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}$`));
  await expect(terminal).toBeHidden();
  await expect(terminalButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".tasks-detail-pane")).toBeFocused();

  // The button starts a new shell, and killing it goes back the same way.
  await terminalButton(page).click();
  await expectLive(page);
  await terminal.getByRole("button", { name: "Kill terminal" }).click();

  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}$`));
  await expect(terminal).toBeHidden();
  await expect(page.locator(".tasks-detail-pane")).toBeFocused();
});

test("opening the terminal on another screen takes it, and the screen that lost it leaves with the toggle", { tag: "@server-steady" }, async ({
  page,
  context,
}) => {
  const threadId = terminalTaskId("screens");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  await page.keyboard.type("echo first-$((2 + 2))");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("first-4");

  const other = await context.newPage();
  await openTask(other, threadId, "/terminal", { annotate: false });
  const otherTerminal = other.locator("caffold-terminal-page");
  await expect(otherTerminal).toHaveAttribute("data-terminal-node", "elsewhere");
  await expect(otherTerminal.getByText("This terminal is open on another screen.")).toBeVisible();
  const otherHint = await enterActionHints(other);
  await expect(otherHint.getByRole("button", { name: / — Open here$/ })).toBeVisible();
  await other.keyboard.press("Escape");
  await expect(otherHint).toBeHidden();

  await otherTerminal.getByRole("button", { name: "Open here" }).click();

  await expectLive(other);
  await expect(terminalRows(other)).toContainText("first-4");
  await expect(page.locator("caffold-terminal-page")).toHaveAttribute(
    "data-terminal-node",
    "elsewhere",
  );

  // The toggle on a screen that lost the terminal goes back without taking it.
  await terminalButton(page).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}$`));
  await expect(terminalButton(page)).toHaveAttribute("aria-pressed", "false");
  const pageTerminal = page.locator("caffold-terminal-page");
  await expect(pageTerminal).toBeHidden();
  await expect(pageTerminal).toHaveAttribute("data-terminal-node", "inactive");
  // Nothing it drew stays behind to show the next time the screen opens.
  await expect(pageTerminal).not.toContainText("first-4");
  await expect(otherTerminal).toHaveAttribute("data-terminal-node", "live");
  await other.close();
});

test("a terminal screen shows nothing of another Task's terminal while its own connects", { tag: "@server-steady" }, async ({
  page,
}) => {
  const first = terminalDetail(terminalTaskId("before-first"), { title: "First terminal task" });
  const second = terminalDetail(terminalTaskId("before-second"), { title: "Second terminal task" });
  const sockets = new Map();
  await installTaskApiFixture(page);
  await page.route("**/api/tasks", (route) =>
    route.fulfill({ json: activeTaskProjection([first.task, second.task]) })
  );
  await page.route("**/api/terminal", (route) => route.fulfill({ status: 204 }));
  await page.routeWebSocket(/\/api\/terminal\/socket/, (socket) => {
    socket.onMessage(() => {});
    sockets.set(new URL(socket.url()).searchParams.get("task"), socket);
  });
  const attach = async (threadId, screen) => {
    await expect.poll(() => sockets.has(threadId)).toBe(true);
    sockets.get(threadId).send(JSON.stringify({ type: "attached" }));
    sockets.get(threadId).send(Buffer.from(screen));
  };
  await page.goto(`/tasks/${first.threadId}`);
  await emitTaskDetailBootstrap(page, first);
  await terminalButton(page).click();
  await attach(first.threadId, "first-screen");
  await expectLive(page);
  await expect(terminalRows(page)).toContainText("first-screen");

  await terminalButton(page).click();
  await page.locator(`caffold-task-navigator .task-row[data-thread-id="${second.threadId}"]`).click();
  await emitTaskDetailBootstrap(page, second);
  await terminalButton(page).click();

  // The second Task's socket is open and its backend has not answered yet.
  await expect.poll(() => sockets.has(second.threadId)).toBe(true);
  const terminal = page.locator("caffold-terminal-page");
  const view = terminal.locator("caffold-terminal-view");
  await expect(terminal).toHaveAttribute("data-terminal-node", "connecting");
  await expect(view).toBeVisible();
  await expect(view).not.toContainText("first-screen");

  await attach(second.threadId, "second-screen");
  await expectLive(page);
  await expect(terminalRows(page)).toContainText("second-screen");
  await expect(terminalRows(page)).not.toContainText("first-screen");
});

test("a Task's terminal starts in the Task's working directory", { tag: "@server-steady" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("task-directory");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);

  await page.keyboard.type(PRINT_DIRECTORY);
  await page.keyboard.press("Enter");

  // The fixture Task works in `src` below the test root, `home`.
  await expect(terminalRows(page)).toContainText("in-home-src");
});

test("a Section's terminal starts in the Section's directory", { tag: "@server-steady" }, async ({
  page,
}) => {
  const sectionId = terminalTaskId("section-directory");
  const projection = activeTaskProjection([terminalDetail(sectionId).task]);
  projection.sections[0].id = sectionId;
  projection.sections[0].name = "src/planner";
  await installTaskApiFixture(page);
  await page.route("**/api/tasks", (route) => route.fulfill({ json: projection }));
  test.info().annotations.push({ type: "terminal", description: `section=${sectionId}` });
  await page.goto(`/?section=${sectionId}`);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);

  await page.keyboard.type(PRINT_DIRECTORY);
  await page.keyboard.press("Enter");

  await expect(terminalRows(page)).toContainText("in-src-planner");
});

test("a Section's shell exits back to the same file and viewer in Review", { tag: "@server-steady" }, async ({ page }) => {
  const sectionId = terminalTaskId("section-review");
  const section = {
    id: sectionId,
    name: "src",
    repository: true,
    tasks: [activeListTask(terminalDetail(sectionId).task)],
  };
  await installTaskApiFixture(page);
  await installTaskReviewFixture(page);
  await page.route("**/api/tasks", (route) =>
    route.fulfill({ json: { sections: [section], unsectioned: [] } })
  );
  test.info().annotations.push({ type: "terminal", description: `section=${sectionId}` });
  const fileUrl = `/?section=${sectionId}&surface=review&nav=files&view=source&file=alpha.rs`;
  await page.goto(fileUrl);
  const source = page.locator("caffold-task-review caffold-code-viewer");
  await expect(source).toContainText("pub const ALPHA");

  await terminalButton(page).click();
  await expect(page).toHaveURL(`/?section=${sectionId}&surface=terminal`);
  await expectPrompt(page);
  await page.keyboard.type("exit");
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(fileUrl);
  await expect(source).toBeVisible();
  await expect(source).toContainText("pub const ALPHA");
});

test("a lost terminal connection shows the recovery notice, and Retry reattaches", { tag: "@server-changes" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("lost");
  const sockets = [];
  // The first socket stands in for one the network drops: it never reaches
  // the backend, so no stale viewer stays attached there. The shell itself is
  // real, started by the request that precedes the socket.
  await page.routeWebSocket(/\/api\/terminal\/socket/, (socket) => {
    sockets.push(socket);
    if (sockets.length > 1) {
      socket.connectToServer();
      return;
    }
    socket.onMessage(() => {});
    socket.send(JSON.stringify({ type: "attached" }));
    socket.send(Buffer.from("$ "));
  });
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);

  await sockets[0].close();

  const terminal = page.locator("caffold-terminal-page");
  await expect(terminal).toHaveAttribute("data-terminal-node", "disconnected");
  await expect(terminal.getByText("The terminal connection was lost.")).toBeVisible();
  const notice = page.locator('.app-foreground-recovery[data-recovery-state="unavailable"]');
  await expect(notice).toBeVisible();

  await notice.getByRole("button", { name: "Retry" }).click();

  await expectLive(page);
  await expect(notice).toBeHidden();
  await expectPrompt(page);
  await page.locator("caffold-terminal-page caffold-terminal-view").click();
  await expect(terminalInput(page)).toBeFocused();
  await page.keyboard.type("echo back-$((3 + 4))");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("back-7");
  expect(sockets).toHaveLength(2);
});

test("a connection the network dropped is replaced when the same tab comes back", { tag: "@server-changes" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("dropped");
  const sockets = [];
  // Closing the page's end leaves the backend's end open, the way a network
  // that drops a connection leaves the backend still attached to it.
  await page.routeWebSocket(/\/api\/terminal\/socket/, (socket) => {
    const server = socket.connectToServer();
    socket.onClose(() => {});
    server.onClose(() => {});
    sockets.push(socket);
  });
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  await page.keyboard.type("echo kept-$((3 + 4))");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("kept-7");

  await sockets[0].close();

  const terminal = page.locator("caffold-terminal-page");
  await expect(terminal).toHaveAttribute("data-terminal-node", "disconnected");
  const notice = page.locator('.app-foreground-recovery[data-recovery-state="unavailable"]');
  await notice.getByRole("button", { name: "Retry" }).click();

  await expectLive(page);
  await expect(terminalRows(page)).toContainText("kept-7");
  expect(sockets).toHaveLength(2);
});

test("a terminal whose library failed to load can open after recovery", { tag: "@server-changes" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("library");
  await openTask(page, threadId);
  let libraryReachable = false;
  await page.route(/^https:\/\/cdn\.jsdelivr\.net\/npm\/@xterm\//, (route) =>
    libraryReachable ? route.fallback() : route.abort("internetdisconnected")
  );
  await terminalButton(page).click();

  const terminal = page.locator("caffold-terminal-page");
  await expect(terminal).toHaveAttribute("data-terminal-node", "disconnected");
  const notice = page.locator('.app-foreground-recovery[data-recovery-state="unavailable"]');
  await expect(notice).toBeVisible();

  libraryReachable = true;
  await notice.getByRole("button", { name: "Retry" }).click();

  // Recovery only looks for a running terminal; the failed open never started one.
  await expect(terminal).toHaveAttribute("data-terminal-node", "empty");
  await terminal.getByRole("button", { name: "Open terminal" }).click();
  await expectLive(page);
  await expectPrompt(page);
});

test("⇧⌘F and Ctrl+Shift+F reach the terminal's own buttons from inside it", { tag: "@server-steady" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("hint-keys");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  const hints = page.locator("caffold-action-hint-dialog > dialog:modal");

  await page.keyboard.press("Meta+Shift+KeyF");
  await expect(hints).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hints).toBeHidden();
  await expect(terminalInput(page)).toBeFocused();

  await page.keyboard.press("Control+Shift+KeyF");
  const kill = hints.getByLabel(/ — Kill terminal$/);
  await expect(kill).toBeVisible();
  await expect(hints.getByLabel(/ — Special keys$/)).toBeVisible();
  const code = await kill.getAttribute("data-action-hint-code");
  await page.keyboard.type(code.toLowerCase());

  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}$`));
  await expect(page.locator("caffold-terminal-page")).toBeHidden();
});

test("F offers the terminal button and the terminal itself", { tag: "@server-steady" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("hints");
  await openTask(page, threadId);

  await activateActionHint(page, "Open terminal");

  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}/terminal$`));
  await expectLive(page);
  await page.locator(".tasks-detail-pane").focus();
  await activateActionHint(page, "Focus terminal");
  await expect(terminalInput(page)).toBeFocused();
});

test("the terminal bar is as tall as the review file header, with its buttons under the header's", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installBrowserDefaults(page);
  await page.route("**/api/terminal", (route) => route.fulfill({ status: 204 }));
  await page.routeWebSocket(/\/api\/terminal\/socket/, (socket) => {
    socket.onMessage(() => {});
    socket.send(JSON.stringify({ type: "attached" }));
  });
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  // A phone's open file leads the screen without the Detail header, in two
  // rows; there the bar is as tall as Review's list heading, one row.
  let reviewHeader = taskReview.locator(
    "caffold-git-diff-changes-tree .changes-tree-panel > header",
  );
  if (testInfo.project.name !== "phone") {
    await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
    reviewHeader = taskReview
      .locator("caffold-review-file-viewer .viewer-panel > header")
      .filter({ visible: true })
      .first();
  }
  // The review draws the opened file's viewer again as it loads; the header's
  // height comes from CSS alone, so any moment it is on screen gives it.
  let reviewHeight = 0;
  await expect.poll(async () => {
    reviewHeight = (await reviewHeader.boundingBox())?.height ?? 0;
    return reviewHeight;
  }).toBeGreaterThan(0);

  await terminalButton(page).click();
  await expectLive(page);

  const barHeight = await page
    .locator("caffold-terminal-page > .terminal-page-bar")
    .evaluate((bar) => bar.getBoundingClientRect().height);
  const buttons = await drawnButtons(page, {
    terminal: "caffold-task-detail-terminal button",
    info: ".task-detail-info-button",
    keyboard: '.terminal-page-bar > [data-terminal-action="special-keys"]',
    kill: '.terminal-page-bar > [data-terminal-action="kill"]',
    toggle: '.terminal-page-bar > [data-terminal-action="header"]',
  });
  expect(barHeight).toBeCloseTo(reviewHeight, 1);
  expect(buttons.kill.left).toBeCloseTo(buttons.terminal.left, 1);
  expect(buttons.kill.right).toBeCloseTo(buttons.terminal.right, 1);
  expect(buttons.toggle.left).toBeCloseTo(buttons.info.left, 1);
  expect(buttons.toggle.right).toBeCloseTo(buttons.info.right, 1);
  expect(buttons.kill.left - buttons.keyboard.right)
    .toBeCloseTo(buttons.toggle.left - buttons.kill.right, 1);
});

// The phone moves the Git menu to the second row, away from the terminal button.
test("a Section's terminal bar aligns its last two buttons with the Git menu and terminal button", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}, testInfo) => {
  await page.route("**/api/terminal", (route) => route.fulfill({ status: 204 }));
  await page.routeWebSocket(/\/api\/terminal\/socket/, (socket) => {
    socket.onMessage(() => {});
    socket.send(JSON.stringify({ type: "attached" }));
  });
  const sectionId = terminalTaskId("section-bar");
  const projection = activeTaskProjection([terminalDetail(sectionId).task]);
  projection.sections[0].id = sectionId;
  // Only a Section in a Git repository shows the Git menu to line the bar up under.
  projection.sections[0].repository = true;
  await installTaskApiFixture(page);
  await page.route("**/api/tasks", (route) => route.fulfill({ json: projection }));
  await page.goto(`/?section=${sectionId}`);

  await terminalButton(page).click();
  await expectLive(page);
  await captureReviewScreenshot(page, testInfo, "terminal-bar-section");

  const buttons = await drawnButtons(page, {
    git: ".task-git-button",
    terminal: "caffold-task-detail-terminal button",
    kill: '.terminal-page-bar > [data-terminal-action="kill"]',
    toggle: '.terminal-page-bar > [data-terminal-action="header"]',
  });
  expect(buttons.kill.left).toBeCloseTo(buttons.git.left, 1);
  expect(buttons.kill.right).toBeCloseTo(buttons.git.right, 1);
  expect(buttons.toggle.left).toBeCloseTo(buttons.terminal.left, 1);
  expect(buttons.toggle.right).toBeCloseTo(buttons.terminal.right, 1);
});

test("Hide header gives the terminal the header's height, and the browser keeps the choice", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("hide-header");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  const header = page.locator("caffold-detail-layout .detail-layout-summary");
  // The side pane toggle, or the compact Back and Task switcher, over the
  // header's corner.
  const corner = page.locator(".task-workspace-route-controls");
  const screenRows = page.locator("caffold-terminal-page .xterm-rows > div");
  const rowCount = () => screenRows.count();
  const hide = page.getByRole("button", { name: "Hide header" });
  const show = page.getByRole("button", { name: "Show header" });
  await expect(header).toBeVisible();
  await expect(corner).toBeVisible();
  await expect(hide).toHaveAttribute("aria-expanded", "true");
  const fullRows = await rowCount();

  await hide.click();

  await expect(show).toHaveAttribute("aria-expanded", "false");
  await expect(header).toBeHidden();
  await expect(corner).toBeHidden();
  await expect.poll(rowCount).toBeGreaterThan(fullRows);
  const rows = await rowCount();
  await page.locator("caffold-terminal-page .xterm-screen").click();
  await page.keyboard.type("stty size");
  await page.keyboard.press("Enter");
  await expect(screenRows.filter({ hasText: new RegExp(`^${rows} \\d+\\s*$`) })).toHaveCount(1);

  await page.reload();
  await emitTaskDetailBootstrap(page, terminalDetail(threadId));

  await expectLive(page);
  await expect(show).toBeVisible();
  await expect(header).toBeHidden();

  // Leaving the terminal brings the header back; coming back hides it again.
  await page.keyboard.press("Meta+KeyJ");
  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}$`));
  await expect(header).toBeVisible();
  await expect(corner).toBeVisible();
  await terminalButton(page).click();
  await expectLive(page);
  await expect(header).toBeHidden();
  await expect(corner).toBeHidden();

  await show.click();

  await expect(hide).toHaveAttribute("aria-expanded", "true");
  await expect(header).toBeVisible();
  await expect(corner).toBeVisible();
  await expect.poll(rowCount).toBe(fullRows);
});

test("without the header the terminal's buttons stand in a column on its right", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await answerTerminalRequests(page);
  await openTask(page, terminalTaskId("column"), "", { annotate: false });
  await terminalButton(page).click();
  await expectLive(page);
  const bar = await terminalBarGeometry(page);
  const [first, second] = bar.buttons;
  const inset = first.top - bar.bar.top;
  const gap = second.left - first.right;
  const iconEnd = () => page.locator("caffold-terminal-page").evaluate((terminal) =>
    Math.max(...[...terminal.shadowRoot.querySelectorAll(".terminal-page-bar > button svg")]
      .filter((icon) => icon.getClientRects().length)
      .map((icon) => icon.getBoundingClientRect().right)));
  const rowIconEnd = await iconEnd();

  await page.getByRole("button", { name: "Hide header" }).click();

  const column = await terminalBarGeometry(page);
  expect(column.buttons.map(({ action }) => action))
    .toEqual(["header", "leave", "special-keys", "kill"]);
  expect(column.page.top).toBeCloseTo(column.detail.top, 1);
  expect(column.bar.top).toBeCloseTo(column.page.top, 1);
  expect(column.bar.right).toBeCloseTo(column.page.right, 1);
  expect(column.bar.left).toBeCloseTo(column.body.right, 1);
  expect(column.body.top).toBeCloseTo(column.page.top, 1);
  // The column ends at the special key row, shown on touch screens.
  expect(column.bar.bottom).toBeCloseTo(column.keys?.top ?? column.page.bottom, 1);
  // One inset on every side of the column, past its 1px border: the bar's,
  // which the bar's bottom border trims by half a pixel. Between the buttons,
  // the bar's gap.
  const top = column.buttons[0];
  const columnInset = top.top - column.bar.top;
  if (testInfo.project.name === "phone") {
    // A phone draws no squares: the column's icons end on the edge line the
    // row's last icon ends on.
    expect(await iconEnd()).toBeCloseTo(rowIconEnd, 1);
  } else {
    expect(column.bar.right - top.right).toBeCloseTo(columnInset, 1);
  }
  expect(top.left - column.bar.left - 1).toBeCloseTo(columnInset, 1);
  expect(Math.abs(columnInset - inset)).toBeLessThanOrEqual(0.51);
  for (let index = 1; index < column.buttons.length; index += 1) {
    expect(column.buttons[index].top - column.buttons[index - 1].bottom).toBeCloseTo(gap, 1);
  }
});

test("Leave terminal in the column goes back to the screen before the terminal", { tag: "@server-steady" }, async ({
  page,
}) => {
  await answerTerminalRequests(page);
  const threadId = terminalTaskId("column-leave");
  await openTask(page, threadId, "", { annotate: false });
  await terminalButton(page).click();
  await expectLive(page);
  await page.getByRole("button", { name: "Hide header" }).click();

  await page.getByRole("button", { name: "Leave terminal" }).click();

  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}$`));
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await expect(page.locator("caffold-detail-layout .detail-layout-summary")).toBeVisible();
});

test("a Section's terminal gives up the Section header too", { tag: "@server-steady" }, async ({
  page,
}) => {
  await answerTerminalRequests(page);
  const sectionId = terminalTaskId("section-column");
  const projection = activeTaskProjection([terminalDetail(sectionId).task]);
  projection.sections[0].id = sectionId;
  await installTaskApiFixture(page);
  await page.route("**/api/tasks", (route) => route.fulfill({ json: projection }));
  await page.goto(`/?section=${sectionId}`);
  const header = page.locator("caffold-detail-layout .detail-layout-summary");
  await terminalButton(page).click();
  await expectLive(page);

  await page.getByRole("button", { name: "Hide header" }).click();

  await expect(header).toBeHidden();
  await page.getByRole("button", { name: "Leave terminal" }).click();
  await expect(page).toHaveURL(new RegExp(`/\\?section=${sectionId}$`));
  await expect(header).toBeVisible();
});

test("⇧⌘F offers the column's buttons and nothing of the hidden header", { tag: "@server-steady" }, async ({
  page,
}) => {
  await answerTerminalRequests(page);
  await openTask(page, terminalTaskId("column-hints"), "", { annotate: false });
  await terminalButton(page).click();
  await expectLive(page);
  const hints = page.locator("caffold-action-hint-dialog > dialog:modal");
  const hint = (label) => hints.getByLabel(new RegExp(` — ${label}$`));
  await page.keyboard.press("Control+Shift+KeyF");
  await expect(hint("Open Conversation")).toBeVisible();
  // The header's terminal button.
  await expect(hint("Leave terminal")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(hints).toBeHidden();

  await page.getByRole("button", { name: "Hide header" }).click();
  await page.keyboard.press("Control+Shift+KeyF");

  for (const label of ["Show header", "Leave terminal", "Special keys", "Kill terminal"]) {
    await expect(hint(label)).toHaveCount(1);
  }
  await expect(hint("Open Conversation")).toHaveCount(0);
  const code = await hint("Show header").getAttribute("data-action-hint-code");
  await page.keyboard.type(code.toLowerCase());
  await expect(page.locator("caffold-detail-layout .detail-layout-summary")).toBeVisible();
});

test("from Working Tree the terminal keeps the header in place and brings no Task list", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}, testInfo) => {
  await installBrowserDefaults(page);
  await page.route("**/api/terminal", (route) => route.fulfill({ status: 204 }));
  await page.routeWebSocket(/\/api\/terminal\/socket/, (socket) => {
    socket.onMessage(() => {});
    socket.send(JSON.stringify({ type: "attached" }));
  });
  const { taskScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  const fileUrl = `/tasks/${taskScenario.threadId}/review?file=planner.rs`;
  await expect(page).toHaveURL(fileUrl);
  const navigator = page.locator(".task-workspace-master-pane");
  const toggle = page.locator(".task-workspace-side-pane-toggle");
  const heading = page.locator(".task-detail-heading").filter({ visible: true });
  await expect(navigator).toBeHidden();
  await expect(toggle).toBeEnabled();
  const reviewHeading = await heading.boundingBox();

  await terminalButton(page).click();
  await expectLive(page);
  await expect(navigator).toBeHidden();
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeDisabled();
  const terminalHeading = await heading.boundingBox();
  expect(terminalHeading.x).toBeCloseTo(reviewHeading.x, 1);
  expect(terminalHeading.y).toBeCloseTo(reviewHeading.y, 1);
  await captureReviewScreenshot(page, testInfo, "terminal-from-working-tree");

  await terminalButton(page).click();
  await expect(page).toHaveURL(fileUrl);
  await expect(page.locator("caffold-terminal-page")).toBeHidden();
  await expect(taskReview.locator("caffold-diff-viewer")).toContainText("new planner behavior");
  await expect(toggle).toBeEnabled();
});

test("the terminal button sits beside Task details and matches its size", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const threadId = terminalTaskId("header-layout");
  const detail = terminalDetail(threadId, {
    title:
      "Keep a long Task title clipped while the terminal and details buttons stay on its row, across desktop, foldable, and phone widths, without pushing either button out of the header",
  });
  await openTask(page, threadId, "", { detail });

  const geometry = await page.evaluate(([terminal, info, heading, actions, title]) => {
    const box = (element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
    };
    return {
      terminal: box(terminal),
      info: box(info),
      heading: box(heading),
      actions: box(actions),
      titleClipped: title.scrollWidth > title.clientWidth,
    };
  }, await elementHandles(page.locator("caffold-detail-layout"), [
    "caffold-task-detail-terminal button",
    ".task-detail-info-button",
    ".task-detail-heading",
    ".detail-layout-actions",
    ".task-detail-heading > h2",
  ]));
  expect(geometry.terminal.width).toBeCloseTo(geometry.info.width, 1);
  expect(geometry.terminal.height).toBeCloseTo(geometry.info.height, 1);
  expect(geometry.terminal.top).toBeCloseTo(geometry.info.top, 1);
  expect(geometry.terminal.right).toBeLessThanOrEqual(geometry.info.left);
  expect(geometry.titleClipped).toBe(true);
  if (testInfo.project.name === "phone") {
    // A phone gives the title its own row; the buttons end the row under it.
    expect(geometry.heading.bottom).toBeLessThanOrEqual(geometry.terminal.top);
  } else {
    expect(geometry.heading.right).toBeLessThanOrEqual(geometry.terminal.left);
  }
  expect(geometry.actions.right).toBeLessThanOrEqual(geometry.terminal.left);
  await captureReviewScreenshot(page, testInfo, "terminal-header-task");

  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  await page.keyboard.type("printf 'layout-%s\\n' check");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("layout-check");
  await captureReviewScreenshot(page, testInfo, "terminal-screen-task");
});

test("a Section's terminal button is its header's last control", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const sectionId = terminalTaskId("section");
  const projection = activeTaskProjection([terminalDetail(sectionId).task]);
  projection.sections[0].id = sectionId;
  await installTaskApiFixture(page);
  await page.route("**/api/tasks", (route) => route.fulfill({ json: projection }));
  test.info().annotations.push({ type: "terminal", description: `section=${sectionId}` });
  await page.goto(`/?section=${sectionId}`);

  const header = page.locator("caffold-detail-layout .detail-layout-summary");
  const button = terminalButton(page);
  await expect(button).toBeEnabled();
  // The header's controls each draw their button in their own root.
  const controls = await header.locator("button").evaluateAll((buttons) =>
    buttons
      .filter((control) => control.getClientRects().length)
      .map((control) => control.getBoundingClientRect()),
  );
  const geometry = await page.evaluate(([terminalButton, summary, controls]) => {
    const terminal = terminalButton.getBoundingClientRect();
    const heading = summary.getBoundingClientRect();
    return {
      lastRight: Math.max(...controls.map(({ right }) => right)),
      terminalRight: terminal.right,
      terminalTop: terminal.top,
      headingTop: heading.top,
      headingBottom: heading.bottom,
    };
  }, [
    ...(await elementHandles(header, [
      "caffold-task-detail-terminal button",
      "caffold-section-detail-summary",
    ])),
    controls,
  ]);
  expect(geometry.terminalRight).toBeCloseTo(geometry.lastRight, 1);
  // A phone gives the title its own row and the buttons the row under it.
  if (testInfo.project.name === "phone") {
    expect(geometry.terminalTop).toBeGreaterThanOrEqual(geometry.headingBottom);
  } else {
    expect(geometry.terminalTop).toBeLessThan(geometry.headingBottom);
  }

  await button.click();
  await expect(page).toHaveURL(new RegExp(`/\\?section=${sectionId}&surface=terminal$`));
  await expectLive(page);
  await captureReviewScreenshot(page, testInfo, "terminal-screen-section");
  await button.click();
  await expect(page).toHaveURL(new RegExp(`/\\?section=${sectionId}$`));
});

test("the terminal ends above the on-screen keyboard and the shell sees the rows left", { tag: "@phone" }, async ({
  page,
}) => {
  await installKeyboardViewport(page);
  const threadId = terminalTaskId("keyboard-inset");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  const keys = page.locator("caffold-terminal-special-keys");
  const keysBottom = async () => {
    const box = await keys.boundingBox();
    return Math.round(box.y + box.height);
  };
  const screenRows = page.locator("caffold-terminal-page .xterm-rows > div");
  const rowCount = () => screenRows.count();
  const fullBottom = await keysBottom();
  const fullRows = await rowCount();

  await page.evaluate(() => window.showKeyboard(300));

  const visibleBottom = await page.evaluate(() =>
    Math.round(window.visualViewport.offsetTop + window.visualViewport.height)
  );
  await expect.poll(keysBottom).toBe(visibleBottom);
  await expect.poll(rowCount).toBeLessThan(fullRows);
  const rows = await rowCount();
  await page.keyboard.type("stty size");
  await page.keyboard.press("Enter");
  await expect(screenRows.filter({ hasText: new RegExp(`^${rows} \\d+\\s*$`) })).toHaveCount(1);

  await page.evaluate(() => window.showKeyboard(0));

  await expect.poll(keysBottom).toBe(fullBottom);
  await expect.poll(rowCount).toBe(fullRows);
});

test("without the header the column and the special key row end above the on-screen keyboard", { tag: "@phone" }, async ({
  page,
}) => {
  await installKeyboardViewport(page);
  await answerTerminalRequests(page);
  await openTask(page, terminalTaskId("column-keyboard"), "", { annotate: false });
  await terminalButton(page).click();
  await expectLive(page);
  await page.getByRole("button", { name: "Hide header" }).click();

  await page.evaluate(() => window.showKeyboard(300));

  const visibleBottom = await page.evaluate(() =>
    Math.round(window.visualViewport.offsetTop + window.visualViewport.height)
  );
  await expect.poll(async () => Math.round((await terminalBarGeometry(page)).keys.bottom))
    .toBe(visibleBottom);
  const column = await terminalBarGeometry(page);
  expect(column.bar.bottom).toBeCloseTo(column.keys.top, 1);
});

test("the special key row starts on touch screens and keeps the choice", { tag: "@phone" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("special-keys");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  const keys = page.locator("caffold-terminal-special-keys");
  await expect(keys).toBeVisible();
  // Nine keys, Copy and Paste last, share the width equally and narrow
  // together without clipping a label.
  const row = () => keys.evaluate((element) => {
    const buttons = [...element.shadowRoot.querySelectorAll("button")];
    const boxes = buttons.map((button) => button.getBoundingClientRect());
    const widths = boxes.map((box) => box.width);
    return {
      fits: element.scrollWidth <= element.clientWidth,
      buttons: buttons.map((button) => button.getAttribute("aria-label")),
      oneLine: new Set(boxes.map((box) => Math.round(box.top))).size === 1,
      sameWidth: Math.max(...widths) - Math.min(...widths) < 0.5,
      unclipped: buttons.every((button) => button.scrollWidth <= button.clientWidth),
    };
  });
  const expected = {
    fits: true,
    buttons: [
      "Escape", "Tab", "Control", "Left arrow", "Up arrow", "Down arrow", "Right arrow",
      "Copy", "Paste",
    ],
    oneLine: true,
    sameWidth: true,
    unclipped: true,
  };
  expect(await row()).toEqual(expected);
  // The row starts and ends on the edge line Task details' icon ends on.
  const viewport = page.viewportSize();
  const details = await page.locator(".task-detail-info-button svg").boundingBox();
  const line = viewport.width - (details.x + details.width);
  const ends = await keys.evaluate((element) => {
    const boxes = [...element.shadowRoot.querySelectorAll("button")]
      .map((button) => button.getBoundingClientRect());
    return [boxes[0].left, window.innerWidth - boxes.at(-1).right];
  });
  expect(ends[0]).toBeCloseTo(line, 0);
  expect(ends[1]).toBeCloseTo(line, 0);
  await expect(clipboardKey(page, "copy")).toBeDisabled();
  await page.setViewportSize({ width: 320, height: viewport.height });
  await expect.poll(row).toEqual(expected);
  await page.setViewportSize(viewport);

  await page.keyboard.type("cat -v");
  await keys.getByRole("button", { name: "Tab" }).tap();
  await page.keyboard.press("Enter");
  await keys.getByRole("button", { name: "Escape" }).tap();
  await keys.getByRole("button", { name: "Up arrow" }).tap();
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("^[^[[A");
  await keys.getByRole("button", { name: "Control" }).tap();
  await expect(keys.getByRole("button", { name: "Control" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.type("c");
  await expect(keys.getByRole("button", { name: "Control" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(terminalRows(page)).toContainText("$");

  // Touch keeps :hover after a tap, so a tapped key keeps its resting look
  // and only keyboard focus darkens one.
  const tab = keys.getByRole("button", { name: "Tab" });
  const resting = await focusLook(keys.getByRole("button", { name: "Down arrow" }));
  expect((await focusLook(tab)).control.backgroundColor).toBe(
    resting.control.backgroundColor,
  );
  await page.keyboard.press("Shift");
  await tab.evaluate((element) => element.focus());
  expect(await tab.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  const focused = await focusLook(tab);
  expect(focused.control.outlineStyle).toBe("none");
  expect(focused.control.backgroundColor).toBe(await tab.evaluate((element) => {
    const swatch = document.createElement("span");
    swatch.style.background = "var(--control-hover-bg)";
    element.after(swatch);
    const color = getComputedStyle(swatch).backgroundColor;
    swatch.remove();
    return color;
  }));

  await page.getByRole("button", { name: "Special keys" }).tap();
  await expect(keys).toBeHidden();
  await page.reload();
  await emitTaskDetailBootstrap(page, terminalDetail(threadId));
  await expectLive(page);
  await expect(keys).toBeHidden();
});

test("one finger dragged over the terminal scrolls its history, and two are left to the browser", { tag: "@foldable" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("touch-scroll");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  // Every row shows a three-digit number, and the last is not on the command line.
  await page.keyboard.type("seq $((100 + 1)) $((200 * 2))");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("400");
  await expectPrompt(page);
  const topRow = async () =>
    Number(await terminalRows(page).locator(":scope > div").first().textContent());
  const bottom = await topRow();

  expect(await dragTerminal(page, 2, 2)).not.toContain(true);
  expect(await dragTerminal(page, 5)).not.toContain(false);

  // Only the one-finger drag moved the history.
  await expect.poll(topRow).toBe(bottom - 5);

  expect(await dragTerminal(page, -3)).not.toContain(false);

  await expect.poll(topRow).toBe(bottom - 2);
});

test("a finger that moves before the hold scrolls and selects nothing", { tag: "@foldable" }, async ({
  page,
}) => {
  await page.clock.install();
  const threadId = terminalTaskId("touch-scroll-no-select");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  await page.keyboard.type("seq $((100 + 1)) $((200 * 2))");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("400");
  await expectPrompt(page);
  const copy = clipboardKey(page, "copy");

  await touchCells(page, "touchstart", [{ column: 1, row: 10 }]);
  expect(await touchCells(page, "touchmove", [{ column: 1, row: 13 }])).toBe(false);
  await page.clock.runFor(2_000);

  await expect(copy).toBeDisabled();
  expect(await touchCells(page, "touchend", [{ column: 1, row: 13 }])).toBe(true);
});

test("a finger held on a word selects it, and Copy puts it on the clipboard and clears it", { tag: "@foldable" }, async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const threadId = terminalTaskId("touch-select");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  await page.keyboard.type("echo 한글-단어 끝; echo copy-$((1 + 2)) tail");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("copy-3 tail");
  await expectPrompt(page);
  const copy = clipboardKey(page, "copy");
  await expect(copy).toBeDisabled();

  const hangul = { column: 3, row: await rowStarting(page, "한글-단어") };
  expect(await touchCells(page, "touchstart", [hangul])).toBe(true);
  await expect(copy).toBeEnabled();
  // Lifting a selecting finger makes no tap of it.
  expect(await touchCells(page, "touchend", [hangul])).toBe(false);
  await copy.click();

  await expect.poll(() => readClipboard(page)).toBe("한글-단어");
  await expect(copy).toHaveAttribute("data-clipboard-result", "copied");
  await expect(copy).toHaveAccessibleName("Copied");
  // The check gives way to a disabled Copy, as the selection went with it.
  await expect(copy).not.toHaveAttribute("data-clipboard-result", "copied");
  await expect(copy).toBeDisabled();

  const word = { column: 2, row: await rowStarting(page, "copy-3") };
  await touchCells(page, "touchstart", [word]);
  await expect(copy).toBeEnabled();
  await touchCells(page, "touchend", [word]);
  await copy.click();
  await expect.poll(() => readClipboard(page)).toBe("copy-3");
});

test("a held finger stretches the selection and scrolls the history at the top row", { tag: "@foldable" }, async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const threadId = terminalTaskId("touch-stretch");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  await page.keyboard.type("seq $((100 + 1)) $((200 * 2))");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("400");
  await expectPrompt(page);
  const rows = await terminalRows(page).locator(":scope > div").count();
  const numberAt = async (row) =>
    Number(await terminalRows(page).locator(":scope > div").nth(row).textContent());
  const top = await numberAt(0);
  const pressedRow = Math.floor(rows / 2);
  const pressed = await numberAt(pressedRow);
  const copy = clipboardKey(page, "copy");

  await touchCells(page, "touchstart", [{ column: 1, row: pressedRow }]);
  await expect(copy).toBeEnabled();
  await touchCells(page, "touchmove", [{ column: 0, row: 0 }]);
  await expect.poll(() => numberAt(0)).toBeLessThan(top - 5);
  await touchCells(page, "touchend", [{ column: 0, row: 0 }]);
  await copy.click();

  // Every number from the top row the history reached down to the held one.
  const lines = (await readClipboard(page)).trim().split("\n").map(Number);
  expect(lines[0]).toBeLessThan(top - 5);
  expect(lines.at(-1)).toBe(pressed);
  expect(lines).toEqual(
    Array.from({ length: pressed - lines[0] + 1 }, (_, index) => lines[0] + index),
  );
});

test("a tap clears a selection without focusing the terminal or reaching a program that uses the mouse", { tag: "@foldable" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("touch-dismiss");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  await page.keyboard.type("echo tap-word-$((2 + 5)); printf '\\033[?1000h'; cat -v");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("tap-word-7");
  await terminalInput(page).evaluate((input) => input.blur());
  const copy = clipboardKey(page, "copy");

  // The program asked for the mouse, and a held finger still selects.
  const word = { column: 1, row: await rowStarting(page, "tap-word-7") };
  await touchCells(page, "touchstart", [word]);
  await expect(copy).toBeEnabled();
  await touchCells(page, "touchend", [word]);
  const tapAt = await cellPoint(page, { column: 4, row: 1 });
  await page.touchscreen.tap(tapAt.x, tapAt.y);

  await expect(copy).toBeDisabled();
  await expect(terminalInput(page)).not.toBeFocused();
  await terminalInput(page).focus();
  await page.keyboard.type("after-tap");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page).locator(":scope > div", { hasText: /^after-tap\s*$/ })).toHaveCount(2);
  await expect(terminalRows(page)).not.toContainText("^[[M");

  // Without a selection the tap reaches the program as before.
  await page.touchscreen.tap(tapAt.x, tapAt.y);
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("^[[M");
});

test("a context menu while a finger is held does not reach xterm.js, and one from a mouse still does", { tag: "@foldable" }, async ({
  page,
}) => {
  const threadId = terminalTaskId("touch-context-menu");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  await page.keyboard.type("echo held-$((3 * 3))");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("held-9");
  const input = terminalInput(page);
  await input.evaluate((element) => element.blur());
  const copy = clipboardKey(page, "copy");
  // xterm.js answers a right click by moving its input under the pointer.
  const contextMenu = (cell) =>
    page.locator("caffold-terminal-page .xterm-screen").evaluate((screen, at) => {
      const target = screen.getRootNode().elementFromPoint(at.x, at.y);
      return target.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        composed: true,
        button: 2,
        clientX: at.x,
        clientY: at.y,
      }));
    }, cell);

  const word = { column: 1, row: await rowStarting(page, "held-9") };
  await touchCells(page, "touchstart", [word]);
  await expect(copy).toBeEnabled();
  expect(await contextMenu(await cellPoint(page, word))).toBe(false);
  await touchCells(page, "touchend", [word]);

  await expect(input).not.toBeFocused();
  expect(await input.evaluate((element) => element.style.zIndex)).not.toBe("1000");

  expect(await contextMenu(await cellPoint(page, word))).toBe(true);
  await expect(input).toBeFocused();
  expect(await input.evaluate((element) => element.style.zIndex)).toBe("1000");
});

test("Paste sends the clipboard to the shell and turns a waiting Ctrl off", { tag: "@phone" }, async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const threadId = terminalTaskId("paste");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  const keys = page.locator("caffold-terminal-special-keys");
  const control = keys.getByRole("button", { name: "Control" });
  const paste = clipboardKey(page, "paste");

  await writeClipboard(page, "echo pasted-$((40 + 2))");
  await paste.tap();
  // The clipboard is read on its own time; Enter waits for the text.
  await expect(terminalRows(page)).toContainText("echo pasted-$((40 + 2))");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("pasted-42");
  await expectPrompt(page);

  // A single pasted letter would become a control character if Ctrl took it.
  await writeClipboard(page, "e");
  await control.tap();
  await expect(control).toHaveAttribute("aria-pressed", "true");
  await paste.tap();
  await expect(control).toHaveAttribute("aria-pressed", "false");
  await expect(
    terminalRows(page).locator(":scope > div", { hasText: /[$#] e\s*$/ }),
  ).toHaveCount(1);
  await page.keyboard.type("cho ctrl-$((1 + 1))");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("ctrl-2");
});

test("a Copy or Paste the browser refuses shows a warning and keeps the selection", { tag: "@foldable" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    const refuse = () => Promise.reject(new DOMException("Refused", "NotAllowedError"));
    Object.defineProperty(Navigator.prototype, "clipboard", {
      configurable: true,
      get: () => ({ writeText: refuse, readText: refuse }),
    });
  });
  const threadId = terminalTaskId("clipboard-refused");
  await openTask(page, threadId);
  await terminalButton(page).click();
  await expectLive(page);
  await expectPrompt(page);
  await page.keyboard.type("echo refused-$((4 * 4))");
  await page.keyboard.press("Enter");
  await expect(terminalRows(page)).toContainText("refused-16");
  const copy = clipboardKey(page, "copy");
  const paste = clipboardKey(page, "paste");

  const word = { column: 1, row: await rowStarting(page, "refused-16") };
  await touchCells(page, "touchstart", [word]);
  await expect(copy).toBeEnabled();
  await touchCells(page, "touchend", [word]);
  await copy.click();

  await expect(copy).toHaveAttribute("data-clipboard-result", "failed");
  await expect(copy).toHaveAccessibleName("Copy failed");
  await expect(copy).not.toHaveAttribute("data-clipboard-result", "failed");
  await expect(copy).toBeEnabled();

  await paste.click();
  await expect(paste).toHaveAttribute("data-clipboard-result", "failed");
  await expect(paste).toHaveAccessibleName("Paste failed");
});

// Prints the last two parts of the shell's directory, in a form its own
// command line does not contain.
const PRINT_DIRECTORY = 'echo "in-$(basename "$(dirname "$PWD")")-$(basename "$PWD")"';

function terminalTaskId(name) {
  const { project, repeatEachIndex } = test.info();
  return `thread-terminal-${name}-${project.name}-${repeatEachIndex}`;
}

function terminalDetail(threadId, { title = "Terminal task" } = {}) {
  const detail = taskDetailFixture();
  return {
    ...detail,
    threadId,
    task: { ...detail.task, id: threadId, threadId, title },
  };
}

async function openTask(page, threadId, suffix = "", { annotate = true, detail } = {}) {
  if (annotate) {
    test.info().annotations.push({ type: "terminal", description: `task=${threadId}` });
  }
  await installTaskApiFixture(page);
  await page.goto(`/tasks/${threadId}${suffix}`);
  await emitTaskDetailBootstrap(page, detail ?? terminalDetail(threadId));
  await expect(terminalButton(page)).toBeEnabled();
}

// Answers the terminal's requests for a test that only looks at its screen.
async function answerTerminalRequests(page) {
  await page.route("**/api/terminal", (route) => route.fulfill({ status: 204 }));
  await page.routeWebSocket(/\/api\/terminal\/socket/, (socket) => {
    socket.onMessage(() => {});
    socket.send(JSON.stringify({ type: "attached" }));
  });
}

// A browser test cannot open the phone's keyboard; the visual viewport the
// page reads shrinks by the keyboard's height instead, as it does on a phone.
async function installKeyboardViewport(page) {
  await page.addInitScript(() => {
    const real = window.visualViewport;
    const viewport = new EventTarget();
    let keyboard = 0;
    for (const name of ["width", "offsetLeft", "offsetTop", "pageLeft", "pageTop", "scale"]) {
      Object.defineProperty(viewport, name, { get: () => real[name] });
    }
    Object.defineProperty(viewport, "height", { get: () => real.height - keyboard });
    Object.defineProperty(window, "visualViewport", { get: () => viewport });
    window.showKeyboard = (height) => {
      keyboard = height;
      viewport.dispatchEvent(new Event("resize"));
    };
  });
}

function terminalButton(page) {
  return page.locator("caffold-task-detail-terminal button");
}

function terminalRows(page) {
  return page.locator("caffold-terminal-page .xterm-rows");
}

function terminalInput(page) {
  return page.locator("caffold-terminal-page .xterm-helper-textarea");
}

async function expectLive(page) {
  await expect(page.locator("caffold-terminal-page")).toHaveAttribute(
    "data-terminal-node",
    "live",
  );
}

// Keys typed before the shell reads its first line can be lost, so a test
// types only once the prompt is on screen.
async function expectPrompt(page) {
  await expect(terminalRows(page)).toContainText(/[$#]\s*$/);
}

// Where each button draws its box, inside its larger hit area. The first
// button on screen for each selector is measured.
async function drawnButtons(page, selectors) {
  return Object.fromEntries(await Promise.all(
    Object.entries(selectors).map(async ([name, selector]) => [
      name,
      await page.locator(selector).evaluateAll((buttons) => {
        const button = buttons.find((element) => element.getClientRects().length);
        const rect = button.getBoundingClientRect();
        const box = ["::before", "::after"]
          .map((pseudo) => getComputedStyle(button, pseudo))
          .find((style) => style.position === "absolute" && style.content !== "none");
        const inset = box ? parseFloat(box.left) : 0;
        return { left: rect.left + inset, right: rect.right - inset };
      }),
    ]),
  ));
}

// The terminal screen's boxes, and where each button of its bar draws its box,
// in the order they stand.
async function terminalBarGeometry(page) {
  return page.locator("caffold-terminal-page").evaluate((terminal) => {
    const box = (element) => {
      if (!element || !element.getClientRects().length) {
        return null;
      }
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    const root = terminal.shadowRoot;
    const buttons = [...root.querySelectorAll(".terminal-page-bar > button")]
      .filter((button) => button.getClientRects().length)
      .map((button) => {
        const inset = parseFloat(getComputedStyle(button, "::before").top);
        const rect = box(button);
        return {
          action: button.dataset.terminalAction,
          left: rect.left + inset,
          right: rect.right - inset,
          top: rect.top + inset,
          bottom: rect.bottom - inset,
        };
      })
      .sort((a, b) => a.top - b.top || a.left - b.left);
    return {
      detail: box(terminal.getRootNode().host),
      page: box(terminal),
      bar: box(root.querySelector(".terminal-page-bar")),
      body: box(root.querySelector(".terminal-page-body")),
      keys: box(root.querySelector("caffold-terminal-special-keys")),
      buttons,
    };
  });
}

// Drags `fingers` from the middle of the terminal screen `rows` rows down, or
// up when negative, and answers for each move whether the page kept it from the
// browser. The drag goes half a row further so the last row always counts.
async function dragTerminal(page, rows, fingers = 1) {
  return page.locator("caffold-terminal-page .xterm-screen").evaluate(
    (screen, { rows, fingers }) => {
      const box = screen.getBoundingClientRect();
      const rowHeight = box.height / screen.querySelectorAll(".xterm-rows > div").length;
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      // The screen sits in the terminal view's shadow root, where a touch lands.
      const target = screen.getRootNode().elementFromPoint(x, y);
      const distance = (rows + Math.sign(rows) / 2) * rowHeight;
      const at = (offset) =>
        Array.from({ length: fingers }, (_, identifier) =>
          new Touch({ identifier, target, clientX: x + identifier * rowHeight, clientY: y + offset })
        );
      const send = (type, touches, changedTouches = touches) =>
        target.dispatchEvent(new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          touches,
          targetTouches: touches,
          changedTouches,
        }));
      const steps = 10;
      send("touchstart", at(0));
      const kept = Array.from({ length: steps }, (_, step) =>
        !send("touchmove", at((distance * (step + 1)) / steps))
      );
      send("touchend", [], at(distance));
      return kept;
    },
    { rows, fingers },
  );
}

function clipboardKey(page, action) {
  return page.locator(`caffold-terminal-special-keys [data-terminal-clipboard="${action}"]`);
}

// The index of the last screen row whose text starts with `text`.
function rowStarting(page, text) {
  return terminalRows(page).locator(":scope > div").evaluateAll(
    (rows, start) => rows.findLastIndex((row) => row.textContent.startsWith(start)),
    text,
  );
}

// The middle of a screen cell, which may lie outside the screen, in page
// coordinates.
function cellPoint(page, cell) {
  return page.locator("caffold-terminal-page .xterm-screen").evaluate((screen, { column, row }) => {
    const { cols, rows } = screen.getRootNode().host.size;
    const box = screen.getBoundingClientRect();
    return {
      x: box.left + ((column + 0.5) * box.width) / cols,
      y: box.top + ((row + 0.5) * box.height) / rows,
    };
  }, cell);
}

// Sends one touch event to the terminal screen with a finger on each cell, as
// the browser would, and returns whether nothing prevented its default.
function touchCells(page, type, cells) {
  return page.locator("caffold-terminal-page .xterm-screen").evaluate(
    (screen, { type, cells }) => {
      const { cols, rows } = screen.getRootNode().host.size;
      const box = screen.getBoundingClientRect();
      // The screen sits in the terminal view's shadow root, where a touch lands.
      const target = screen.getRootNode().elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      const fingers = cells.map(({ column, row }, identifier) => new Touch({
        identifier,
        target,
        clientX: box.left + ((column + 0.5) * box.width) / cols,
        clientY: box.top + ((row + 0.5) * box.height) / rows,
      }));
      const down = type === "touchend" ? [] : fingers;
      return target.dispatchEvent(new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        touches: down,
        targetTouches: down,
        changedTouches: fingers,
      }));
    },
    { type, cells },
  );
}

function readClipboard(page) {
  return page.evaluate(() => navigator.clipboard.readText());
}

function writeClipboard(page, text) {
  return page.evaluate((value) => navigator.clipboard.writeText(value), text);
}
