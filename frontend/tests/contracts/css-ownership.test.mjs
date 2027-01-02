import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { effectiveSelectors } from "./css-ownership.mjs";

const frontendRoot = fileURLToPath(new URL("../../", import.meta.url));
// A shared style is any stylesheet directly under a `component-styles/`
// directory.
const sharedStyles = discoverFiles(frontendRoot, ".css").filter((path) =>
  /(?:^|\/)component-styles\/[^/]+\.css$/.test(path));
const baseStyles = "caffold-element/base.css";

// Stylesheets a component puts in the shadow root it renders into, by owner.
const shadowRootStyles = new Map([
  ["action-hints/components/dialog.css", "caffold-action-hint-dialog"],
  ["components/docx-viewer.css", "caffold-docx-viewer"],
  ["components/docx-viewer/components/document.css", "caffold-docx-document"],
  ["components/file-navigator.css", "caffold-file-navigator"],
  ["components/file-list.css", "caffold-file-list"],
  ["components/file-tree.css", "caffold-file-tree"],
  ["components/file-viewer.css", "caffold-review-file-viewer"],
  ["components/file-viewer/components/audio-viewer.css", "caffold-audio-viewer"],
  ["components/file-viewer/components/code-name-menu.css", "caffold-code-name-menu"],
  ["components/file-viewer/components/code-viewer.css", "caffold-code-viewer"],
  ["components/file-viewer/components/code-viewer/components/minimap.css", "caffold-code-minimap"],
  ["components/file-viewer/components/diff-viewer.css", "caffold-diff-viewer"],
  ["components/file-viewer/components/video-viewer.css", "caffold-video-viewer"],
  ["components/file-viewer/components/visual-diff.css", "caffold-visual-diff"],
  ["components/file-viewer/components/zoom-control.css", "caffold-zoom-control"],
  ["components/file-viewer/components/details.css", "caffold-file-details"],
  ["components/copy-value.css", "caffold-copy-value"],
  ["components/form-dialog.css", "caffold-form-dialog"],
  ["components/git-compare-browser.css", "caffold-git-compare-browser"],
  ["components/git-compare-tree.css", "caffold-git-compare-tree"],
  ["components/loading-text.css", "caffold-loading-text"],
  ["components/markdown-preview.css", "caffold-markdown-preview"],
  ["components/pagination.css", "caffold-pagination"],
  ["components/pagination/components/button.css", "caffold-pagination-button"],
  ["components/pane-resizer.css", "caffold-pane-resizer"],
  ["components/hwp-viewer.css", "caffold-hwp-viewer"],
  ["components/pdf-viewer.css", "caffold-pdf-viewer"],
  ["components/pptx-viewer.css", "caffold-pptx-viewer"],
  ["components/pptx-viewer/components/document.css", "caffold-pptx-document"],
  ["components/segmented-control.css", "caffold-segmented-control"],
  ["components/select.css", "caffold-select"],
  ["components/split-view.css", "caffold-split-view"],
  ["components/terminal-view.css", "caffold-terminal-view"],
  ["components/xlsx-viewer.css", "caffold-xlsx-viewer"],
  ["components/xlsx-viewer/components/sheet-tabs.css", "caffold-xlsx-sheet-tabs"],
  ["keyboard-navigation/components/hud.css", "caffold-scroll-mode-hud"],
  ["keyboard-navigation/components/presentation.css", "caffold-keyboard-navigation-presentation"],
  ["keyboard-navigation/components/selector.css", "caffold-scroll-surface-selector"],
  ["keyboard-navigation/components/shortcut-dialog.css", "caffold-keyboard-shortcut-dialog"],
  ["keyboard-navigation/components/shortcut-list.css", "caffold-keyboard-shortcut-list"],
  ["pages/(task-workspace)/codex-status/components/reset-credit-dialog.css", "caffold-codex-reset-credit-dialog"],
  ["pages/(task-workspace)/codex-status/components/runtime-restart-dialog.css", "caffold-codex-runtime-restart-dialog"],
  ["pages/(task-workspace)/codex-status/components/runtime-update-dialog.css", "caffold-codex-runtime-update-dialog"],
  ["pages/(task-workspace)/bots/new/page.css", "caffold-bot-new"],
  ["pages/(task-workspace)/bots/layout.css", "caffold-bots-page"],
  ["pages/(task-workspace)/bots/(detail)/files/page.css", "caffold-bot-files"],
  ["pages/(task-workspace)/bots/(detail)/layout.css", "caffold-bot-detail"],
  ["pages/(task-workspace)/bots/(detail)/board/page.css", "caffold-bot-board"],
  ["pages/(task-workspace)/bots/(detail)/board/components/graph.css", "caffold-issue-graph"],
  ["pages/(task-workspace)/bots/(detail)/board/components/graph/components/minimap.css", "caffold-board-minimap"],
  ["pages/(task-workspace)/bots/(detail)/board/components/issue-dialog.css", "caffold-issue-dialog"],
  ["pages/(task-workspace)/bots/(detail)/board/components/list-item.css", "caffold-board-list-item"],
  ["pages/(task-workspace)/bots/(detail)/board/components/task-state.css", "caffold-board-task-state"],
  ["pages/(task-workspace)/bots/(detail)/board/components/tools.css", "caffold-board-tools"],
  ["pages/(task-workspace)/bots/(detail)/components/handoff-dialog.css", "caffold-bot-handoff-dialog"],
  ["pages/(task-workspace)/bots/components/navigator.css","caffold-bot-navigator"],
  ["pages/(task-workspace)/bots/calendar/page.css", "caffold-bot-calendar"],
  ["pages/(task-workspace)/bots/voice-chat/page.css", "caffold-call-list"],
  ["pages/(task-workspace)/components/voice-chat.css", "caffold-voice-chat"],
  ["pages/(task-workspace)/components/voice-chat/components/dial.css", "caffold-call-dial"],
  ["pages/(task-workspace)/settings/voice-chat/page.css", "caffold-settings-voice-chat-page"],
  ["pages/(task-workspace)/bots/calendar/components/bot-filter.css", "caffold-bot-filter"],
  ["pages/(task-workspace)/bots/components/(schedule)/run-outcome.css", "caffold-run-outcome"],
  ["pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.css", "caffold-schedule-calendar"],
  ["pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/day.css", "caffold-schedule-day"],
  ["pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/month-picker.css", "caffold-month-picker"],
  ["pages/(task-workspace)/bots/components/(schedule)/schedule-details.css", "caffold-schedule-details"],
  ["pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.css", "caffold-schedule-dialog"],
  ["pages/(task-workspace)/bots/components/(schedule)/schedule-items.css", "caffold-schedule-items"],
  ["pages/(task-workspace)/bots/(detail)/components/bot-header.css","caffold-bot-header"],
  ["pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation.css", "caffold-bot-automation"],
  ["pages/(task-workspace)/bots/(detail)/components/bot-header/components/subscribed-tasks.css", "caffold-bot-subscribed-tasks"],
  ["pages/(task-workspace)/components/navigation.css", "caffold-task-workspace-navigation"],
  ["pages/(task-workspace)/components/server-mark.css", "caffold-server-mark"],
  ["pages/(task-workspace)/components/language-server-install-dialog.css", "caffold-language-server-install-dialog"],
  ["pages/(task-workspace)/components/update-task-dialog.css", "caffold-update-task-dialog"],
  ["pages/(task-workspace)/layout.css", "caffold-task-workspace"],
  ["pages/(task-workspace)/notes/components/document.css", "caffold-note-document"],
  ["pages/(task-workspace)/notes/components/info.css", "caffold-notes-info"],
  ["pages/(task-workspace)/notes/components/info/components/copy-markdown.css", "caffold-notes-info-copy-markdown"],
  ["pages/(task-workspace)/notes/components/info/components/copy-path.css", "caffold-notes-info-copy-path"],
  ["pages/(task-workspace)/notes/components/info/components/download.css", "caffold-notes-info-download"],
  ["pages/(task-workspace)/notes/components/navigator.css", "caffold-notes-navigator"],
  ["pages/(task-workspace)/notes/layout.css", "caffold-notes-workspace"],
  ["pages/(task-workspace)/settings/about/page.css", "caffold-settings-about-page"],
  ["pages/(task-workspace)/settings/appearance/page.css", "caffold-settings-appearance-page"],
  ["pages/(task-workspace)/settings/components/runtime.css", "caffold-settings-runtime"],
  ["pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.css", "caffold-settings-runtime-restart-dialog"],
  ["pages/(task-workspace)/settings/claude/page.css", "caffold-settings-claude-page"],
  ["pages/(task-workspace)/settings/claude/components/update-dialog.css", "caffold-settings-claude-update-dialog"],
  ["pages/(task-workspace)/settings/codex/page.css", "caffold-settings-codex-page"],
  ["pages/(task-workspace)/settings/components/action-card.css", "caffold-settings-action-card"],
  ["pages/(task-workspace)/settings/components/alert.css", "caffold-settings-alert"],
  ["pages/(task-workspace)/settings/components/note.css", "caffold-settings-note"],
  ["pages/(task-workspace)/settings/components/detail-list.css", "caffold-settings-detail-list"],
  ["pages/(task-workspace)/settings/components/navigator.css", "caffold-settings-navigator"],
  ["pages/(task-workspace)/settings/components/navigator/components/item.css", "caffold-settings-navigator-item"],
  ["pages/(task-workspace)/settings/components/provider-list.css", "caffold-settings-provider-list"],
  ["pages/(task-workspace)/settings/components/provider-list/components/key-dialog.css", "caffold-settings-key-dialog"],
  ["pages/(task-workspace)/settings/components/provider-list/components/key-removal-dialog.css", "caffold-settings-key-removal-dialog"],
  ["pages/(task-workspace)/settings/components/refresh-button.css", "caffold-settings-refresh-button"],
  ["pages/(task-workspace)/settings/display-language/page.css", "caffold-settings-display-language-page"],
  ["pages/(task-workspace)/settings/files/page.css", "caffold-settings-files-page"],
  ["pages/(task-workspace)/settings/fonts/page.css", "caffold-settings-fonts-page"],
  ["pages/(task-workspace)/settings/grok/page.css", "caffold-settings-grok-page"],
  ["pages/(task-workspace)/settings/antigravity/page.css", "caffold-settings-antigravity-page"],
  ["pages/(task-workspace)/settings/goose/components/model-tree.css", "caffold-goose-model-tree"],
  ["pages/(task-workspace)/settings/goose/page.css", "caffold-settings-goose-page"],
  ["pages/(task-workspace)/settings/copilot/page.css", "caffold-settings-copilot-page"],
  ["pages/(task-workspace)/settings/browser-use/page.css", "caffold-settings-browser-use-page"],
  ["pages/(task-workspace)/settings/muse/page.css", "caffold-settings-muse-page"],
  ["pages/(task-workspace)/settings/decision-model/page.css", "caffold-settings-decision-model-page"],
  ["pages/(task-workspace)/settings/keyboard/page.css", "caffold-settings-keyboard-page"],
  ["pages/(task-workspace)/settings/language-servers/page.css", "caffold-settings-language-servers-page"],
  ["pages/(task-workspace)/settings/layout.css", "caffold-settings-workspace"],
  ["pages/(task-workspace)/settings/name-and-icon/page.css", "caffold-settings-name-and-icon-page"],
  ["pages/(task-workspace)/settings/devices/page.css", "caffold-settings-devices-page"],
  ["pages/(task-workspace)/settings/notifications/page.css", "caffold-settings-notifications-page"],
  ["pages/(task-workspace)/settings/remote-access/page.css", "caffold-settings-remote-access-page"],
  ["pages/(task-workspace)/settings/previews/page.css", "caffold-settings-previews-page"],
  ["pages/(task-workspace)/settings/previews/components/proxy-port.css", "caffold-settings-preview-proxy-port"],
  ["pages/(task-workspace)/settings/voice/page.css", "caffold-settings-voice-page"],
  ["pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.css", "caffold-commit-changes-tree"],
  ["pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/page.css", "caffold-git-log-commit-page"],
  ["pages/(task-workspace)/tasks/(detail)/(git)/(log)/layout.css", "caffold-git-log-layout"],
  ["pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.css", "caffold-git-log-list-page"],
  ["pages/(task-workspace)/tasks/(detail)/(git)/compare/page.css", "caffold-git-compare-page"],
  ["pages/(task-workspace)/tasks/(detail)/(git)/layout.css", "caffold-task-git-layout"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.css", "caffold-github-issue-detail-page"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/(issues)/layout.css", "caffold-github-issues-layout"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.css", "caffold-github-issues-list-page"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.css", "caffold-github-pull-detail-page"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/components/tree.css", "caffold-github-pull-files-tree"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/page.css", "caffold-github-pull-files-page"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/layout.css", "caffold-github-pulls-layout"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.css", "caffold-github-pulls-list-page"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.css", "caffold-github-markdown"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog.css", "caffold-github-task-start-dialog"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-issue.css", "caffold-github-issue-task-source"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.css", "caffold-github-pull-task-source"],
  ["pages/(task-workspace)/tasks/(detail)/(github)/layout.css", "caffold-task-github-layout"],
  ["pages/(task-workspace)/tasks/(detail)/(review)/components/branch-changes.css", "caffold-review-branch-changes"],
  ["pages/(task-workspace)/tasks/(detail)/(review)/components/places.css", "caffold-review-places"],
  ["pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file.css", "caffold-review-selected-file"],
  ["pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes.css", "caffold-review-working-tree-changes"],
  ["pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.css", "caffold-git-diff-changes-tree"],
  ["pages/(task-workspace)/tasks/(detail)/(review)/layout.css", "caffold-task-review"],
  ["pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts.css", "caffold-section-conversation-shortcuts"],
  ["pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts/components/fork-dialog.css", "caffold-conversation-fork-dialog"],
  ["pages/(task-workspace)/tasks/(detail)/(section)/components/github-shortcuts.css", "caffold-section-github-shortcuts"],
  ["pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery.css", "caffold-section-folder-recovery"],
  ["pages/(task-workspace)/tasks/(detail)/(section)/components/summary.css", "caffold-section-detail-summary"],
  ["pages/(task-workspace)/tasks/(detail)/(section)/layout.css", "caffold-section-detail"],
  ["pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.css", "caffold-broken-task-delete-dialog"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane.css", "caffold-conversation-pane"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.css", "caffold-follow-up-composer-dock"],
  ["pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.css", "caffold-task-detail-notice"],
  ["pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.css", "caffold-task-force-archive-dialog"],
  ["pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.css", "caffold-task-handoff-dialog"],
  ["pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.css", "caffold-task-fork-dialog"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.css", "caffold-command-dialog"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.css", "caffold-tool-call-dialog"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.css", "caffold-tool-call-piece"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.css", "caffold-agent-message-dialog"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.css", "caffold-conversation"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.css", "caffold-active-turn"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.css", "caffold-approval"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.css", "caffold-assistant-message"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message/components/suggested-prompts.css", "caffold-assistant-message-suggested-prompts"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.css", "caffold-changed-files"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.css", "caffold-run-group"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.css", "caffold-thinking"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.css", "caffold-command"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/event-capsule.css", "caffold-event-capsule"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.css", "caffold-tool-call"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.css", "caffold-markdown"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.css", "caffold-code-block"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.css", "caffold-message-attachments"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.css", "caffold-older-history"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.css", "caffold-user-message"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.css", "caffold-work-details"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.css", "caffold-current-plan"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.css", "caffold-current-plan-document-dialog"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.css", "caffold-markdown-preview-dialog"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.css", "caffold-mermaid-preview-dialog"],
  ["pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.css", "caffold-mermaid-diagram"],
  ["pages/(task-workspace)/tasks/(detail)/(task)/components/summary.css", "caffold-task-detail-summary"],
  ["pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.css", "caffold-task-detail-info"],
  ["pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.css", "caffold-task-detail-info-actions"],
  ["pages/(task-workspace)/tasks/(detail)/(task)/layout.css", "caffold-task-detail"],
  ["pages/(task-workspace)/components/(conversation)/floating-conversation.css", "caffold-floating-conversation"],
  ["pages/(task-workspace)/tasks/(detail)/components/git-menu.css", "caffold-task-detail-git"],
  ["pages/(task-workspace)/tasks/(detail)/components/header.css", "caffold-detail-header"],
  ["pages/(task-workspace)/tasks/(detail)/components/terminal-button.css", "caffold-task-detail-terminal"],
  ["pages/(task-workspace)/tasks/(detail)/layout.css", "caffold-detail-layout"],
  ["pages/(task-workspace)/tasks/(detail)/terminal/components/special-keys.css", "caffold-terminal-special-keys"],
  ["pages/(task-workspace)/components/browser-view/components/password-dialog.css", "caffold-browser-password-dialog"],
  ["pages/(task-workspace)/components/browser-view.css", "caffold-browser-view"],
  ["pages/(task-workspace)/tasks/(detail)/terminal/page.css", "caffold-terminal-page"],
  ["pages/(task-workspace)/tasks/components/active-task-list.css", "caffold-active-task-list"],
  ["pages/(task-workspace)/tasks/components/active-task-list/components/section.css", "caffold-active-task-section"],
  ["pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.css", "caffold-active-task-row"],
  ["pages/(task-workspace)/tasks/components/archived-delete-dialog.css", "caffold-task-archived-delete-dialog"],
  ["pages/(task-workspace)/tasks/components/archived-task-list.css", "caffold-archived-task-list"],
  ["pages/(task-workspace)/components/(conversation)/composer.css", "caffold-composer"],
  ["pages/(task-workspace)/components/(conversation)/composer/components/attachments.css", "caffold-composer-attachments"],
  ["pages/(task-workspace)/components/(conversation)/composer/components/command-hint.css", "caffold-command-hint"],
  ["pages/(task-workspace)/components/(conversation)/composer/components/command-menu.css", "caffold-command-menu"],
  ["pages/(task-workspace)/components/(conversation)/composer/components/context-usage.css", "caffold-context-usage"],
  ["pages/(task-workspace)/components/voice-level-meter.css", "caffold-voice-level-meter"],
  ["pages/(task-workspace)/components/(conversation)/content-dialog.css", "caffold-content-dialog"],
  ["pages/(task-workspace)/components/(conversation)/preview-dialog.css", "caffold-preview-dialog"],
  ["pages/(task-workspace)/components/preview-list.css", "caffold-preview-list"],
  ["pages/(task-workspace)/components/(conversation)/image-preview-dialog.css", "caffold-image-preview-dialog"],
  ["pages/(task-workspace)/tasks/components/navigator.css", "caffold-task-navigator"],
  ["pages/(task-workspace)/tasks/components/task-absence.css", "caffold-task-absence"],
  ["pages/(task-workspace)/tasks/components/task-create.css", "caffold-task-create"],
  ["pages/(task-workspace)/tasks/components/directory-field.css", "caffold-task-directory-field"],
  ["pages/(task-workspace)/components/(conversation)/conversation-status-chip.css", "caffold-conversation-status-chip"],
  ["pages/(task-workspace)/tasks/components/task-store-recovery.css", "caffold-task-store-recovery"],
  ["pages/(task-workspace)/components/conversation-switcher-button.css", "caffold-conversation-switcher-button"],
  ["pages/(task-workspace)/components/conversation-switcher-dialog.css", "caffold-conversation-switcher-dialog"],
  ["pages/(task-workspace)/components/(conversation)/turn-options.css", "caffold-turn-options"],
  ["pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.css", "caffold-model-picker"],
  ["pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.css", "caffold-permission-picker"],
  ["pages/(task-workspace)/tasks/layout.css", "caffold-tasks-page"],
  ["pages/(task-workspace)/tasks/new/page.css", "caffold-task-new"],
  ["pages/(task-workspace)/tasks/recovery/page.css", "caffold-task-recovery"],
  ["pages/components/build-mismatch-alert.css", "caffold-build-mismatch-alert"],
  ["pages/components/update-dialog.css", "caffold-update-dialog"],
  ["pages/components/update-result-dialog.css", "caffold-update-result-dialog"],
  ["pages/layout.css", "caffold-app-shell"],
]);

// Child hosts drawn outside the component entry point and placed in its shadow root.
const placedChildren = new Map([
  ["caffold-code-viewer", ["caffold-code-name-menu"]],
  ["caffold-detail-layout", ["caffold-task-review", "caffold-task-git-layout", "caffold-task-github-layout"]],
  ["caffold-diff-viewer", ["caffold-code-name-menu"]],
  ["caffold-notes-workspace", ["caffold-notes-navigator"]],
]);

test("resolves flat and nested selectors to the same ownership surface", () => {
  const selectors = effectiveSelectors(`
    caffold-owner {
      color: var(--text);

      & .internal {
        display: grid;
      }

      @media (max-width: 860px) {
        > caffold-child {
          display: block;
        }
      }

      caffold-workspace[data-mode="review"] & .contextual {
        min-width: 0;
      }
    }
  `);

  assert.deepEqual(selectors, [
    "caffold-owner",
    "caffold-owner .internal",
    "caffold-owner > caffold-child",
    'caffold-workspace[data-mode="review"] caffold-owner .contextual',
  ]);
});

test("omits declaration-free nesting containers from effective selectors", () => {
  const selectors = effectiveSelectors(`
    @media (max-width: 860px) {
      caffold-owner {
        & .internal {
          display: grid;
        }
      }
    }
  `);

  assert.deepEqual(selectors, ["caffold-owner .internal"]);
});

test("frontend CSS manifest covers every stylesheet", () => {
  const discovered = discoverFiles(frontendRoot, ".css");
  const declared = [
    ...shadowRootStyles.keys(),
    ...sharedStyles,
    baseStyles,
    "styles.css",
  ].sort();
  assert.deepEqual(declared, discovered);
});

test("a shadow root's stylesheet is its owner's alone and names no element outside the root", () => {
  for (const [path, owner] of shadowRootStyles) {
    const css = readFileSync(`${frontendRoot}${path}`, "utf8");
    const module = readFileSync(`${frontendRoot}${path.replace(/\.css$/, ".ts")}`, "utf8");
    const name = path.split("/").pop();
    assert.match(module, new RegExp(`customElement\\("${owner}"\\)`), path);
    assert.match(module, new RegExp(`from "\\./${name.replace(".", "\\.")}\\.js"`), path);

    // A constructed stylesheet drops `@import`; the host is `:host`.
    assert.doesNotMatch(css, /@import\b/, path);
    // A pseudo-element goes after `:host(…)`; inside it, the rule is dropped.
    assert.doesNotMatch(css, /:host\([^)]*::/, path);
    // `:has()` inside `:host()` looks at the host's own children, never the root's.
    assert.doesNotMatch(css, /:host\([^)]*:has\(/, path);
    const selectors = effectiveSelectors(css);
    assert.ok(selectors.some((selector) => selector.startsWith(":host")), path);

    // Another element by name only as a child host the owner draws and places.
    for (const selector of selectors) {
      for (const [element] of selector.matchAll(/caffold-[a-z0-9-]+/g)) {
        assert.ok(
          module.includes(`<${element}`) ||
            module.includes(`createElement("${element}")`) ||
            placedChildren.get(owner)?.includes(element),
          `${path} names ${element}, which ${owner} does not draw`,
        );
        // The element ends the selector, or an argument of a closing `:is()`.
        assert.match(
          selector,
          new RegExp(`${element}(?:\\[[^\\]]*\\]|:[\\w-]+)*(?:,[^()]*)?\\)?$`),
          `${path} reaches inside ${element}: ${selector}`,
        );
      }
    }
  }
});

// WebKit hides a container named on a host from the shadow roots of the
// components drawn inside it.
test("a container another stylesheet queries is not named on a host", () => {
  const stylesheets = discoverFiles(frontendRoot, ".css").map((path) => [
    path,
    readFileSync(`${frontendRoot}${path}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""),
  ]);
  for (const [path, css] of stylesheets) {
    for (const [, selectors, body] of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
      if (!selectors.split(",").some((selector) => selector.trim().startsWith(":host"))) continue;
      const name = body.match(/\bcontainer(?:-name)?\s*:\s*([\w-]+)/)?.[1];
      if (!name || name === "none") continue;
      const outside = stylesheets
        .filter(([other, otherCss]) =>
          other !== path && new RegExp(`@container\\s+${name}(?![\\w-])`).test(otherCss))
        .map(([other]) => other);
      assert.deepEqual(outside, [], `${path} names ${name} on its host`);
    }
  }
});

test("the base rules every tree takes name no component and import nothing", () => {
  const css = readFileSync(`${frontendRoot}${baseStyles}`, "utf8");
  assert.doesNotMatch(css, /@import\b|caffold-/);
  const entrypoint = readFileSync(`${frontendRoot}styles.css`, "utf8");
  assert.deepEqual(
    [...entrypoint.matchAll(/@import\s+"([^"]+)"/g)].map(([, path]) => path),
    [`./${baseStyles}`],
  );
  assert.ok(entrypoint.startsWith(`@import "./${baseStyles}";`));
});

test("shared styles target only their scope root and pseudo surface", () => {
  assert.ok(sharedStyles.length > 0);
  for (const path of sharedStyles) {
    const css = readFileSync(`${frontendRoot}${path}`, "utf8");
    const selectors = effectiveSelectors(css);
    assert.ok(selectors.length > 0, path);
    for (const selector of selectors) {
      assert.match(
        selector,
        /^:scope(?::disabled:hover|:(?:disabled|hover|focus-visible|checked)|\[aria-pressed="true"\]|\[data-placement="above"\]|\[data-emphasis(?:="(?:primary|danger)")?\](?::(?:disabled|hover))?)?(?:::(?:before|backdrop))?$/,
        path,
      );
    }

    // A source may name the keyframes it defines, but never a consumer.
    const ownKeyframes = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map(([, name]) => name);
    const consumerFacing = ownKeyframes.reduce((text, name) => text.replaceAll(name, ""), css);
    assert.doesNotMatch(consumerFacing, /@import\b|url\s*\(|caffold-/i, path);
  }
});

test("components apply shared styles from `component-styles/` directories and use them for nothing else", () => {
  let applied = 0;
  for (const path of discoverFiles(frontendRoot, ".ts")) {
    const module = readFileSync(`${frontendRoot}${path}`, "utf8");
    const defaults = new Map(
      [...module.matchAll(/^import (\w+) from "([^"]+)";$/gm)].map(([, name, specifier]) => [name, specifier]),
    );
    for (const [, name] of module.matchAll(/\bscopedStyle\(\s*(\w+),/g)) {
      assert.match(defaults.get(name) ?? "", /(?:^|\/)component-styles\/[^/]+\.css\.js$/, `${path} applies ${name}`);
      applied += 1;
    }

    for (const [name, specifier] of defaults) {
      if (!/(?:^|\/)component-styles\//.test(specifier)) continue;
      const uses = module.match(new RegExp(`\\b${name}\\b`, "g")).length - 1;
      const applications =
        module.match(new RegExp(`\\bscopedStyle\\(\\s*${name},`, "g"))?.length ?? 0;
      assert.equal(uses, applications, `${path} uses ${name} other than as a shared style`);
    }
  }
  assert.ok(applied > 0);
});

test("global styles remain parseable without claiming a component owner", () => {
  const css = readFileSync(`${frontendRoot}styles.css`, "utf8");
  assert.ok(effectiveSelectors(css).length > 0);
});

test("Settings detail pages do not reserve space for the master-pane workspace navigation", () => {
  const paths = [
    "pages/(task-workspace)/settings/appearance/page.css",
    "pages/(task-workspace)/settings/files/page.css",
    "pages/(task-workspace)/settings/fonts/page.css",
    "pages/(task-workspace)/settings/language-servers/page.css",
    "pages/(task-workspace)/settings/notifications/page.css",
    "pages/(task-workspace)/settings/name-and-icon/page.css",
    "pages/(task-workspace)/settings/remote-access/page.css",
    "pages/(task-workspace)/settings/previews/page.css",
    "pages/(task-workspace)/settings/codex/page.css",
    "pages/(task-workspace)/settings/claude/page.css",
    "pages/(task-workspace)/settings/grok/page.css",
    "pages/(task-workspace)/settings/antigravity/page.css",
    "pages/(task-workspace)/settings/goose/page.css",
    "pages/(task-workspace)/settings/copilot/page.css",
    "pages/(task-workspace)/settings/muse/page.css",
    "pages/(task-workspace)/settings/voice/page.css",
    "pages/(task-workspace)/settings/about/page.css",
  ];
  for (const path of paths) {
    const css = readFileSync(`${frontendRoot}${path}`, "utf8");
    assert.equal(
      /--task-workspace-navigation-(?:size|clearance)/.test(css),
      false,
      `${path} must not reserve space for an overlaid workspace navigation`,
    );
  }
});

function discoverFiles(directory, extension, prefix = "") {
  const paths = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "tests") {
      continue;
    }
    const relativePath = `${prefix}${entry.name}`;
    if (entry.isDirectory()) {
      paths.push(...discoverFiles(`${directory}${entry.name}/`, extension, `${relativePath}/`));
    } else if (entry.isFile() && entry.name.endsWith(extension)) {
      paths.push(relativePath);
    }
  }
  return paths.sort();
}
