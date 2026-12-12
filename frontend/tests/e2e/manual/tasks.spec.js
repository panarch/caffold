import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import {
  installManualDefaults,
  installManualLanguageServers,
  installManualRepository,
  installManualTasks,
  MANUAL_SECTION_ID,
  MANUAL_TASKS,
  MANUAL_UPLOAD_PROMPT,
  attachManualUploadFiles,
} from "../support/manual-fixture.js";
import { captureReviewScreenshot } from "../support/task-fixtures.js";
import { formDialog } from "../support/form-dialog.js";

// Each test renders one state the user manual shows and checks what the
// manual says about it before capturing the image. See docs/development/testing.md.

test.use({ timezoneId: "UTC", locale: "en-US" });

for (const theme of ["light", "dark"]) {
  test.describe(`${theme} manual screenshots`, () => {
    test.beforeEach(async ({ page }) => {
      await installBrowserDefaults(page);
      await installManualDefaults(page, theme);
      await installManualTasks(page);
      await installManualRepository(page);
    });

    test("a finished Task shows its answer, plan, and Sections", { tag: ["@desktop", "@phone"] }, async ({ page }, testInfo) => {
      const task = MANUAL_TASKS.darkTheme;
      await page.goto(`/tasks/${task.threadId}`);

      const tasksPage = page.locator("caffold-tasks-page");
      await expect(tasksPage).toHaveAttribute("data-tasks-view", "detail");
      await expect(tasksPage.locator(".task-detail-heading")).toContainText(task.title);
      await expect(
        tasksPage.locator('caffold-task-assistant-message[data-message-phase="final"]'),
      ).toContainText("Dark theme is ready to review");
      await expect(
        tasksPage.locator("caffold-task-current-plan .task-current-plan-strip"),
      ).toHaveAttribute("data-presentation", "ready");
      if (testInfo.project.name === "desktop") {
        const navigator = page.locator("caffold-task-navigator");
        await expect(
          navigator.locator("caffold-active-task-list .task-repository-header"),
        ).toHaveText([
          /lumen/, /lumen-api/, /launch/,
        ]);
        await expect(
          navigator.locator(`.task-row[data-thread-id="${task.threadId}"] .task-row-worktree`),
        ).toBeVisible();
      }
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `task-conversation-${theme}`);
    });

    test("work details list the command and the changed files", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto(`/tasks/${MANUAL_TASKS.darkTheme.threadId}`);

      const conversation = page.locator("caffold-task-conversation");
      await conversation.getByText("3 updates").click();
      await expect(conversation).toContainText("npm test -- settings");
      await expect(conversation).toContainText("src/settings/ThemePicker.tsx");
      // Scrolled to the end, the answer clears the plan floating above the Composer.
      await conversation.locator(":scope > .task-conversation-scroll").evaluate((scroller) => {
        scroller.scrollTop = 0;
      });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `task-work-details-${theme}`);
    });

    test("New Task shows the worktree guide", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto("/tasks/new?cwd=Workspace%2Flumen");

      await expect(
        page.locator("caffold-task-new caffold-task-directory-field .task-directory-field-path"),
      ).toHaveText("Workspace/lumen");
      await expect(page.getByText("Move this task into its own worktree.", { exact: false })).toBeVisible();
      await expect(page.getByText("Now review PR #123.")).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `new-task-${theme}`);
    });

    test("New Task groups the models by agent", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto("/tasks/new?cwd=Workspace%2Flumen");

      const form = page.locator('.task-new-form[data-task-form="create"]');
      await form.getByRole("button", { name: /^Choose model/ }).click();
      const menu = form.locator(".task-model-popover");
      await expect(menu.locator(".task-provider-option")).toHaveText([
        "Codex", "Claude", "Grok", "Antigravity", "GitHub Copilot",
      ]);
      await expect(menu.locator('section[aria-label="Reasoning level"]')).toBeVisible();
      await expect(menu.locator('section[aria-label="Speed"]')).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `new-task-model-picker-${theme}`);
    });

    test("attached files wait in the Composer", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto("/tasks/new?cwd=Workspace%2Flumen");

      const form = page.locator('.task-new-form[data-task-form="create"]');
      await form.locator("textarea[name='prompt']").fill(MANUAL_UPLOAD_PROMPT);
      await attachManualUploadFiles(form);
      await expect(form.getByRole("button", { name: "Attach files" })).toBeVisible();
      await expect(form.locator(".task-composer-attachment")).toHaveCount(1);
      await expect(form.getByRole("button", { name: "Preview upload-stall.png" })).toBeVisible();
      await expect(form.locator(".task-composer-file")).toHaveCount(1);
      await expect(form.locator(".task-composer-file")).toContainText("upload.log");
      await expect(form.getByRole("button", { name: /^Remove / })).toHaveCount(2);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `composer-attachments-${theme}`);
    });

    test("a sent prompt shows its pictures and lists its attached files", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto(`/tasks/${MANUAL_TASKS.uploadsReview.threadId}`);

      const message = page.locator("caffold-task-user-message").first();
      await expect(message).toContainText("Attached files:");
      await expect(message).toContainText(".caffold/uploads/20260924-134012-k3v9/upload.log");
      await expect(message.locator(".task-message-attachment")).toHaveCount(1);
      await expect(
        page.locator('caffold-task-assistant-message[data-message-phase="final"]'),
      ).toContainText("The last chunk is never acknowledged");
      await page.locator("caffold-task-conversation > .task-conversation-scroll").evaluate((scroller) => {
        scroller.scrollTop = -scroller.scrollHeight;
      });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `conversation-attachments-${theme}`);
    });

    test("an approval request waits in the conversation", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto(`/tasks/${MANUAL_TASKS.flakyCheckout.threadId}`);

      const card = page.locator('.task-approval-card[data-approval-id="checkout-repeat"]');
      await expect(card).toContainText("npx playwright test tests/e2e/checkout.spec.ts --repeat-each=20");
      await expect(card.getByRole("button")).toHaveText([
        "Allow", "Allow for this session", "Deny", "Deny and Stop",
      ]);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `approval-card-${theme}`);
    });

    test("the approval-mode list includes Caffold decides", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto(`/tasks/${MANUAL_TASKS.darkTheme.threadId}`);

      const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
      await form.getByRole("button", { name: "Choose approval mode" }).click();
      const menu = form.getByRole("menu", { name: "Approval modes" });
      await expect(menu.locator(".task-permission-option")).toHaveCount(4);
      await expect(menu).toContainText("Caffold decides");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `approval-modes-${theme}`);
    });

    test("the plan's title and count sit above the Composer", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto(`/tasks/${MANUAL_TASKS.darkTheme.threadId}`);

      await expect(
        page.locator('caffold-task-assistant-message[data-message-phase="final"]'),
      ).toContainText("Open Working Tree to review the four changed files.");
      const strip = page.locator("caffold-task-current-plan .task-current-plan-strip");
      await expect(strip).toHaveAttribute("data-presentation", "ready");
      await expect(strip).toContainText("Dark theme for Settings");
      await expect(strip).toContainText("5 / 5");
      const pane = await page.locator("caffold-task-conversation").boundingBox();
      const plan = await strip.boundingBox();
      const composer = await page.locator('.task-follow-up-form[data-task-form="follow-up"]').boundingBox();
      const top = plan.y - 16;
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `current-plan-${theme}`, {
        clip: {
          x: pane.x,
          y: top,
          width: pane.width,
          height: composer.y + composer.height + 8 - top,
        },
      });
    });

    test("the Checklist opens from the plan above the Composer", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto(`/tasks/${MANUAL_TASKS.darkTheme.threadId}`);

      const currentPlan = page.locator("caffold-task-current-plan");
      await currentPlan.getByRole("button", { name: "Open checklist: 5 of 5 complete" }).click();
      const documentDialog = currentPlan.locator("caffold-current-plan-document-dialog");
      await expect(documentDialog.locator("caffold-task-content-dialog > dialog")).toHaveAttribute("open", "");
      await expect(documentDialog.locator("caffold-markdown-preview")).toHaveAttribute(
        "data-render-state",
        "markdown",
      );
      await expect(documentDialog).toContainText("Run the settings test suite");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `current-plan-checklist-${theme}`);
    });

    test("Task details turns language servers on for the Task's repository", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await installManualLanguageServers(page, { enabled: false });
      await page.goto(`/tasks/${MANUAL_TASKS.darkTheme.threadId}`);

      await page.getByRole("button", { name: /^Task details/ }).click();
      const details = page.locator(".task-detail-popover");
      await expect(details).toContainText("Go to definition and Find references.");
      const languageServers = details.getByRole("switch", { name: "Language servers" });
      await expect(languageServers).toBeEnabled();
      await expect(languageServers).not.toBeChecked();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `task-details-language-servers-${theme}`);
    });

    test("Task details offers to install a language server the host lacks", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await installManualLanguageServers(page, { installed: false });
      await page.goto(`/tasks/${MANUAL_TASKS.darkTheme.threadId}`);

      await page.getByRole("button", { name: /^Task details/ }).click();
      const details = page.locator(".task-detail-popover");
      await expect(details).toContainText(
        "TypeScript/JavaScript: typescript-language-server is not installed.",
      );
      await expect(
        details.getByRole("button", { name: "Ask an agent to install typescript-language-server" }),
      ).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `task-details-language-servers-not-installed-${theme}`);
    });

    test("Task details shows the worktree and holds Pin, Fork, and Archive actions", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto(`/tasks/${MANUAL_TASKS.darkTheme.threadId}`);

      const archived = page.locator("caffold-archived-task-list");
      await expect(archived.getByRole("button", { name: /^Restore / })).toHaveCount(2);
      await expect(archived.locator(".task-archived-row").getByRole("button", { name: /^Delete / })).toHaveCount(2);
      await expect(archived.getByRole("button", { name: /^Delete loaded archived tasks in / })).toHaveCount(2);
      await expect(archived.locator("time")).toHaveCount(2);
      await expect(archived.locator("caffold-task-status-chip")).toHaveCount(0);

      await page.getByRole("button", { name: /^Task details/ }).click();
      const details = page.locator(".task-detail-popover");
      await expect(details).toBeVisible();
      await expect(details).toContainText(MANUAL_TASKS.darkTheme.worktree.branch);
      await expect(details.getByText("Task ID", { exact: true })).toBeVisible();
      await expect(details.getByRole("button", { name: "Copy Task ID" })).toBeVisible();
      await expect(details.getByRole("button", { name: "Pin task" })).toBeVisible();
      await expect(details.getByRole("button", { name: "Fork task" })).toBeVisible();
      await expect(details.getByRole("button", { name: "Archive task" })).toBeVisible();
      await expect(details.locator('[data-task-info-action="handoff"]')).toHaveCount(0);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `task-details-${theme}`);
    });

    test("Fork task chooses the folder the new Task starts in", { tag: "@desktop" }, async ({ page }, testInfo) => {
      const repository = MANUAL_TASKS.darkTheme.worktree.repositoryRootPath;
      await page.route(/\/api\/list(?:\?|$)/, (route) => {
        const path = new URL(route.request().url()).searchParams.get("path") ?? "";
        const folders = path === repository ? [".github", "docs", "public", "src", "tests"] : [];
        return route.fulfill({
          json: {
            root: "/",
            path,
            git: null,
            entries: folders.map((name) => ({
              name,
              path: `${path}/${name}`,
              kind: "directory",
              isSymlink: false,
              supported: true,
              gitIgnored: false,
              git: null,
            })),
          },
        });
      });
      await page.goto(`/tasks/${MANUAL_TASKS.darkTheme.threadId}`);
      await page.getByRole("button", { name: /^Task details/ }).click();
      await page.locator(".task-detail-popover").getByRole("button", { name: "Fork task" }).click();
      const dialog = formDialog(page, { name: "Fork task", exact: true });
      await expect(dialog).toContainText(
        "Copies this Task's conversation into a new Task in the folder you choose.",
      );
      await expect(dialog).toContainText("The new Task won't have the changes in this Task's worktree.");
      await expect(
        dialog.locator("caffold-task-directory-field .task-directory-field-path"),
      ).toHaveText(repository);
      await expect(dialog.locator("caffold-file-tree .file-tree-name")).toHaveText([
        "..",
        "docs",
        "public",
        "src",
        "tests",
        ".github",
      ]);
      await expect(dialog.getByRole("button", { name: "Fork task", exact: true })).toBeEnabled();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `task-fork-${theme}`);
    });

    test("Task handoff starts from another agent in the model picker", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto(`/tasks/${MANUAL_TASKS.darkTheme.threadId}`);
      const composer = page.locator(".task-follow-up-form");
      const trigger = composer.getByRole("button", { name: /^Choose model/ });
      await expect(trigger).toHaveText("6 Astra · high");
      const current = await trigger.innerText();
      await trigger.click();
      const picker = composer.locator(".task-model-popover");
      await picker.getByRole("button", { name: "Claude", exact: true }).click();
      await expect(picker.getByRole("button", { name: "Continue with Claude", exact: true })).toBeVisible();
      await expect(picker).toContainText("reads this conversation and the current files");
      await expect(trigger).toHaveText(current);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `task-handoff-picker-${theme}`);
    });

    test("Task handoff selects an agent and explains the shared worktree", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto(`/tasks/${MANUAL_TASKS.darkTheme.threadId}`);
      const composer = page.locator(".task-follow-up-form");
      await composer.getByRole("button", { name: /^Choose model/ }).click();
      const picker = composer.locator(".task-model-popover");
      await picker.getByRole("button", { name: "Claude", exact: true }).click();
      await picker.getByRole("button", { name: "Continue with Claude", exact: true }).click();
      const dialog = formDialog(page, { name: "Continue with another agent", exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText("Only the selected model runs the preparation turn");
      await expect(dialog).toContainText("The previous Task remains available for reading its history");
      await expect(dialog.getByRole("button", { name: "Continue with selected agent", exact: true })).toBeEnabled();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `task-handoff-${theme}`);
    });

    test("a Section opens New Task in its directory", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto(`/?section=${MANUAL_SECTION_ID}`);

      const detail = page.locator("caffold-detail-layout");
      await expect(detail.locator("caffold-section-detail .task-composer-panel")).toBeVisible();
      await expect(detail.locator("caffold-section-conversation-shortcuts")).toContainText(
        "Existing conversations",
      );
      await expect(
        detail.locator("caffold-section-github-shortcuts").getByRole("button"),
      ).toHaveText(["Issues", "Pull Requests"]);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `section-detail-${theme}`);
    });

    test("a conversation fork lists supported agents and previews the selected source", { tag: "@desktop" }, async ({ page }, testInfo) => {
      const sourceId = "cc4d185a-ff87-4c2d-9f70-7c2a7ec05963";
      await page.route(/\/api\/task-forks\/preview$/, route => route.fulfill({json:{
        provider:"claude",sourceId,displayName:"Settings accessibility review",
        summary:"Continue the keyboard navigation review.",status:{type:"notLoaded"},backgroundWork:false,canFork:true,
        cwd:"/Users/avery/Workspace/lumen",lastActivityMs:Date.UTC(2026,9,30,9,15),
        recentHistory:[{role:"user",text:"Review keyboard navigation in Settings."},{role:"assistant",text:"The focus order is clear. Next, check the theme selector on a narrow screen."}],
      }}));
      await page.goto(`/?section=${MANUAL_SECTION_ID}`);
      await page.getByRole("button", {name:"Fork conversation"}).click();
      const dialog = formDialog(page, {name:"Fork a conversation"});
      await expect(dialog.getByLabel("Agent").locator("option")).toHaveText([
        "Codex",
        "Claude",
        "Grok",
        "Antigravity",
        "GitHub Copilot",
        "Muse Code",
      ]);
      await dialog.getByLabel("Agent").selectOption("claude");
      await dialog.getByLabel("Session ID").fill(sourceId);
      await dialog.getByRole("button", {name:"Preview conversation"}).click();
      await expect(dialog.locator("[data-fork-preview=provider]")).toHaveText("Claude");
      await expect(dialog.locator("[data-fork-preview=status]")).toHaveText("Live status unavailable");
      await expect(dialog.getByRole("button", {name:"Fork task"})).toBeEnabled();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `conversation-fork-${theme}`);
    });
  });
}
