const CACHE_NAME = "caffold-shell-__CAFFOLD_BUILD_ID__";
const CACHE_PREFIX = "caffold-shell-";
const BUILD_ID = CACHE_NAME.slice(CACHE_PREFIX.length);
const SHELL_NETWORK_TIMEOUT_MS = 3000;
const ACTIVATE_PREPARED_BUILD_MESSAGE = "caffold:activate-prepared-build";
const CLAIM_PREPARED_BUILD_MESSAGE = "caffold:claim-prepared-build";
const GET_BUILD_ID_MESSAGE = "caffold:get-build-id";
const GET_STARTUP_MODULE_COUNT_MESSAGE = "caffold:get-startup-module-count";
const PRUNE_SHELL_CACHES_MESSAGE = "caffold:prune-shell-caches";
const UPDATE_CONTROLLED_MESSAGE = "caffold:update-controlled";
const UPDATE_READY_MESSAGE = "caffold:update-ready";
const NOTIFICATION_ACTIVATION_MESSAGE = "caffold:notification-activation";

// The kind a waiting Task's notice carries; a finished turn's notice carries a
// terminal status and no kind. A notice this worker cannot read is dropped
// rather than shown.
const ACTION_REQUIRED_KIND = "actionRequired";
const AGENT_MESSAGE_KIND = "agentMessage";

// The host's name, icon, and localized description can change within a
// build, so the browser always asks the server for the manifest.
const APP_SHELL_ASSETS = [
  "/",
  "/assets/styles.css",
  "/assets/app.js",
  "/assets/pages/(task-workspace)/settings/devices/page.locale.js",
  "/assets/pages/(task-workspace)/settings/devices/page.css.js",
  "/assets/pages/(task-workspace)/settings/devices/page.js",
  "/assets/api/devices.js",
  "/assets/device-session.js",
  "/assets/host-locale.js",
  "/assets/localization.js",
  "/assets/pages/(task-workspace)/notes/components/info.locale.js",
  "/assets/pages/(task-workspace)/notes/components/info/components/copy-markdown.locale.js",
  "/assets/pages/(task-workspace)/notes/components/info/components/copy-path.locale.js",
  "/assets/pages/(task-workspace)/notes/components/info/components/download.locale.js",
  "/assets/pages/(task-workspace)/settings/display-language/page.css.js",
  "/assets/pages/(task-workspace)/settings/display-language/page.locale.js",
  "/assets/pages/(task-workspace)/settings/display-language/page.js",
  "/assets/pages/(task-workspace)/settings/sections.locale.js",
  "/assets/pages/(task-workspace)/settings/sections.js",
  "/assets/pages/(task-workspace)/settings/components/navigator.locale.js",
  "/assets/pages/(task-workspace)/settings/components/navigator/components/item.locale.js",
  "/assets/pages/(task-workspace)/settings/layout.locale.js",
  "/assets/action-hint-scope.locale.js",
  "/assets/action-hints/components/dialog.locale.js",
  "/assets/api/request.locale.js",
  "/assets/api/response-error.locale.js",
  "/assets/api/task-detail.locale.js",
  "/assets/chunked-fetch/transfer.locale.js",
  "/assets/components/copy-value.locale.js",
  "/assets/components/docx-viewer.locale.js",
  "/assets/components/docx-viewer/components/document.locale.js",
  "/assets/components/file-navigator.locale.js",
  "/assets/components/file-list.locale.js",
  "/assets/components/file-tree.locale.js",
  "/assets/components/file-viewer-presentation.locale.js",
  "/assets/components/file-viewer.locale.js",
  "/assets/components/file-viewer/code-names.locale.js",
  "/assets/components/file-viewer/components/audio-viewer.locale.js",
  "/assets/components/file-viewer/components/code-name-menu.locale.js",
  "/assets/components/file-viewer/components/code-viewer.locale.js",
  "/assets/components/file-viewer/components/details.locale.js",
  "/assets/components/file-viewer/components/diff-viewer.locale.js",
  "/assets/components/file-viewer/components/video-viewer.locale.js",
  "/assets/components/file-viewer/components/visual-diff.locale.js",
  "/assets/components/file-viewer/components/zoom-control.locale.js",
  "/assets/components/git-compare-browser.locale.js",
  "/assets/components/git-compare-tree.locale.js",
  "/assets/components/hwp-viewer.locale.js",
  "/assets/components/icons.locale.js",
  "/assets/components/markdown-preview.locale.js",
  "/assets/components/pagination.locale.js",
  "/assets/components/pagination/components/button.locale.js",
  "/assets/components/pane-resizer.locale.js",
  "/assets/components/pdf-viewer.locale.js",
  "/assets/components/pptx-viewer.locale.js",
  "/assets/components/pptx-viewer/components/document.locale.js",
  "/assets/components/segmented-control.locale.js",
  "/assets/components/split-view.locale.js",
  "/assets/components/terminal-view.locale.js",
  "/assets/components/xlsx-viewer.locale.js",
  "/assets/components/xlsx-viewer/components/sheet-tabs.locale.js",
  "/assets/file-status.locale.js",
  "/assets/fonts.locale.js",
  "/assets/keyboard-navigation.locale.js",
  "/assets/keyboard-navigation/components/hud.locale.js",
  "/assets/keyboard-navigation/components/selector.locale.js",
  "/assets/keyboard-navigation/components/shortcut-dialog.locale.js",
  "/assets/keyboard-navigation/components/shortcut-list.locale.js",
  "/assets/keyboard-navigation/shortcuts.locale.js",
  "/assets/pages/(task-workspace)/codex-status/components/reset-credit-dialog.locale.js",
  "/assets/pages/(task-workspace)/codex-status/components/runtime-restart-dialog.locale.js",
  "/assets/pages/(task-workspace)/codex-status/components/runtime-update-dialog.locale.js",
  "/assets/pages/(task-workspace)/codex-status/lifecycle.locale.js",
  "/assets/pages/(task-workspace)/codex-status/model.locale.js",
  "/assets/pages/(task-workspace)/codex-status/runtime-restart-lifecycle.locale.js",
  "/assets/pages/(task-workspace)/codex-status/runtime-update-lifecycle.locale.js",
  "/assets/pages/(task-workspace)/components/conversation-switcher-button.locale.js",
  "/assets/pages/(task-workspace)/components/conversation-switcher-dialog.locale.js",
  "/assets/pages/(task-workspace)/components/language-server-install-dialog.locale.js",
  "/assets/pages/(task-workspace)/components/navigation.locale.js",
  "/assets/pages/(task-workspace)/components/update-task-dialog.locale.js",
  "/assets/pages/(task-workspace)/layout.locale.js",
  "/assets/pages/(task-workspace)/live-updates.locale.js",
  "/assets/pages/(task-workspace)/notes/components/document.locale.js",
  "/assets/pages/(task-workspace)/notes/components/navigator.locale.js",
  "/assets/pages/(task-workspace)/notes/layout.locale.js",
  "/assets/pages/(task-workspace)/notes/tree.locale.js",
  "/assets/pages/(task-workspace)/settings/about/page.locale.js",
  "/assets/pages/(task-workspace)/settings/antigravity/page.locale.js",
  "/assets/pages/(task-workspace)/settings/goose/page.locale.js",
  "/assets/pages/(task-workspace)/settings/goose/components/model-tree.locale.js",
  "/assets/pages/(task-workspace)/settings/appearance/page.locale.js",
  "/assets/pages/(task-workspace)/settings/claude/components/update-dialog.locale.js",
  "/assets/pages/(task-workspace)/settings/claude/display.locale.js",
  "/assets/pages/(task-workspace)/settings/claude/lifecycle.locale.js",
  "/assets/pages/(task-workspace)/settings/claude/page.locale.js",
  "/assets/pages/(task-workspace)/settings/codex/page.locale.js",
  "/assets/pages/(task-workspace)/settings/components/provider-list.locale.js",
  "/assets/pages/(task-workspace)/settings/components/provider-list/components/key-dialog.locale.js",
  "/assets/pages/(task-workspace)/settings/components/provider-list/components/key-removal-dialog.locale.js",
  "/assets/pages/(task-workspace)/settings/components/refresh-button.locale.js",
  "/assets/pages/(task-workspace)/settings/components/runtime.locale.js",
  "/assets/pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.locale.js",
  "/assets/pages/(task-workspace)/settings/copilot/page.locale.js",
  "/assets/pages/(task-workspace)/settings/muse/page.locale.js",
  "/assets/pages/(task-workspace)/settings/copilot/usage.locale.js",
  "/assets/pages/(task-workspace)/settings/decision-model/lifecycle.locale.js",
  "/assets/pages/(task-workspace)/settings/decision-model/page.locale.js",
  "/assets/pages/(task-workspace)/settings/files/page.locale.js",
  "/assets/pages/(task-workspace)/settings/fonts/lifecycle.locale.js",
  "/assets/pages/(task-workspace)/settings/fonts/page.locale.js",
  "/assets/pages/(task-workspace)/settings/grok/display.locale.js",
  "/assets/pages/(task-workspace)/settings/grok/page.locale.js",
  "/assets/pages/(task-workspace)/settings/keyboard/page.locale.js",
  "/assets/pages/(task-workspace)/settings/language-servers/lifecycle.locale.js",
  "/assets/pages/(task-workspace)/settings/language-servers/page.locale.js",
  "/assets/pages/(task-workspace)/settings/name-and-icon/lifecycle.locale.js",
  "/assets/pages/(task-workspace)/settings/name-and-icon/page.locale.js",
  "/assets/pages/(task-workspace)/settings/notifications/lifecycle.locale.js",
  "/assets/pages/(task-workspace)/settings/notifications/page.locale.js",
  "/assets/pages/(task-workspace)/settings/remote-access/page.locale.js",
  "/assets/pages/(task-workspace)/settings/previews/page.locale.js",
  "/assets/pages/(task-workspace)/settings/previews/components/proxy-port.locale.js",
  "/assets/pages/(task-workspace)/settings/remote-access/tailscale.locale.js",
  "/assets/pages/(task-workspace)/settings/voice/lifecycle.locale.js",
  "/assets/pages/(task-workspace)/settings/voice/page.locale.js",
  "/assets/pages/(task-workspace)/task-store-status/model.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/page.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/layout.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/layout.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/components/tree.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/page.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/layout.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-issue.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/layout.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/state.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/branch-changes.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/places.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file/content.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/layout.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts/components/fork-dialog.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/github-shortcuts.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/layout.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/active-turn.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command/model.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group/model.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call/model.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/entries.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/event-rows.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/turn-rows.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/model.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions/language-servers.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/layout.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/history.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload/paths.locale.js",
  "/assets/pages/(task-workspace)/conversation-session.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/floating-conversation.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/components/git-menu.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/components/header.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/components/terminal-button.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/layout.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/terminal/components/special-keys.locale.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/terminal/page.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list/components/section.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.locale.js",
  "/assets/pages/(task-workspace)/unseen-complete.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/archived-delete-dialog.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/archived-task-list.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/components/attachments.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/components/command-menu.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/components/context-usage.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/voice-input.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/voice-recorder.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/directory-field.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/directory-field/control.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/directory-path.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/image-preview-dialog.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/navigator.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/task-absence.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/task-create.locale.js",
  "/assets/pages/(task-workspace)/tasks/components/task-store-recovery.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/picker-popover.locale.js",
  "/assets/pages/(task-workspace)/tasks/layout.locale.js",
  "/assets/pages/(task-workspace)/tasks/new/page.locale.js",
  "/assets/pages/(task-workspace)/tasks/recovery/page.locale.js",
  "/assets/pages/(task-workspace)/runtime-state.locale.js",
  "/assets/pages/(task-workspace)/tasks/stream.locale.js",
  "/assets/pages/(task-workspace)/task-events.locale.js",
  "/assets/pages/(task-workspace)/task-format.locale.js",
  "/assets/pages/(task-workspace)/tasks/task-list-model.locale.js",
  "/assets/pages/components/build-mismatch-alert.locale.js",
  "/assets/pages/components/update-dialog.locale.js",
  "/assets/pages/components/update-result-dialog.locale.js",
  "/assets/pages/layout.locale.js",
  "/assets/settings.locale.js",
  "/assets/theme.locale.js",
  "/assets/watch.locale.js",
  "/assets/components/dom.locale.js",
  "/assets/build-info.js",
  "/assets/lit/index.js",
  "/assets/lit/async-directive.js",
  "/assets/lit/decorators.js",
  "/assets/lit/directives/keyed.js",
  "/assets/lit/directives/live.js",
  "/assets/lit/directives/repeat.js",
  "/assets/lit/directives/unsafe-html.js",
  "/assets/lit-html/lit-html.js",
  "/assets/lit-html/async-directive.js",
  "/assets/lit-html/directive.js",
  "/assets/lit-html/directive-helpers.js",
  "/assets/lit-html/directives/keyed.js",
  "/assets/lit-html/directives/live.js",
  "/assets/lit-html/directives/repeat.js",
  "/assets/lit-html/directives/unsafe-html.js",
  "/assets/lit-html/is-server.js",
  "/assets/lit-element/lit-element.js",
  "/assets/@lit/reactive-element/reactive-element.js",
  "/assets/@lit/reactive-element/css-tag.js",
  "/assets/@lit/reactive-element/decorators/base.js",
  "/assets/@lit/reactive-element/decorators/custom-element.js",
  "/assets/@lit/reactive-element/decorators/event-options.js",
  "/assets/@lit/reactive-element/decorators/property.js",
  "/assets/@lit/reactive-element/decorators/query-all.js",
  "/assets/@lit/reactive-element/decorators/query-assigned-elements.js",
  "/assets/@lit/reactive-element/decorators/query-assigned-nodes.js",
  "/assets/@lit/reactive-element/decorators/query-async.js",
  "/assets/@lit/reactive-element/decorators/query.js",
  "/assets/@lit/reactive-element/decorators/state.js",
  "/assets/tslib/tslib.es6.mjs",
  "/assets/api.js",
  "/assets/api/agents.js",
  "/assets/api/browser-use.js",
  "/assets/pages/(task-workspace)/settings/browser-use/page.js",
  "/assets/pages/(task-workspace)/settings/browser-use/page.locale.js",
  "/assets/pages/(task-workspace)/settings/browser-use/page.css.js",
  "/assets/pages/(task-workspace)/components/browser-view.js",
  "/assets/pages/(task-workspace)/components/browser-view.locale.js",
  "/assets/pages/(task-workspace)/components/browser-view.css.js",
  "/assets/pages/(task-workspace)/components/browser-view/components/password-dialog.js",
  "/assets/pages/(task-workspace)/components/browser-view/components/password-dialog.locale.js",
  "/assets/pages/(task-workspace)/components/browser-view/components/password-dialog.css.js",
  "/assets/api/decision-model.js",
  "/assets/api/files.js",
  "/assets/api/fonts.js",
  "/assets/api/git.js",
  "/assets/api/github.js",
  "/assets/api/language-servers.js",
  "/assets/api/live.js",
  "/assets/api/notes.js",
  "/assets/api/push.js",
  "/assets/api/request.js",
  "/assets/api/response-error.js",
  "/assets/api/server.js",
  "/assets/api/task-detail.js",
  "/assets/api/previews.js",
  "/assets/api/bots.js",
  "/assets/api/tasks.js",
  "/assets/api/terminal.js",
  "/assets/api/voice.js",
  "/assets/action-hint-scope.js",
  "/assets/element-declarations.js",
  "/assets/shadow-roots.js",
  "/assets/server-identity.js",
  "/assets/popover-focus.js",
  "/assets/caffold-element.js",
  "/assets/caffold-element/base.css",
  "/assets/caffold-element/base.css.js",
  "/assets/markdown-images.js",
  "/assets/markdown-images.locale.js",
  "/assets/component-styles/markdown-image-reserved.css.js",
  "/assets/scoped-style.js",
  "/assets/component-styles/compact-icon-button.css.js",
  "/assets/component-styles/button.css.js",
  "/assets/component-styles/switch.css.js",
  "/assets/component-styles/details-popover.css.js",
  "/assets/origin-reachability.js",
  "/assets/file-status.js",
  "/assets/chunked-fetch.js",
  "/assets/chunked-fetch/cell-scheduler.js",
  "/assets/chunked-fetch/in-flight-limit.js",
  "/assets/chunked-fetch/transfer.js",
  "/assets/fonts.js",
  "/assets/navigation-routes.js",
  "/assets/settings.js",
  "/assets/theme.js",
  "/assets/fonts/GeistSans-Variable.woff2",
  "/assets/fonts/GeistMonoNerdFontMono-Regular.woff2",
  "/assets/fonts/GeistMonoNerdFontMono-Bold.woff2",
  "/assets/icons/caffold.png",
  "/assets/icons/favicon-32.png",
  "/assets/icons/icon-192.png",
  "/assets/icons/icon-512.png",
  "/assets/icons/maskable-192.png",
  "/assets/icons/maskable-512.png",
  "/assets/icons/apple-touch-icon.png",
  "/assets/brand/git-logomark-light.svg",
  "/assets/brand/git-logomark-dark.svg",
  "/assets/brand/github-invertocat-light.svg",
  "/assets/brand/github-invertocat-dark.svg",
  "/assets/brand/codex-template.png",
  "/assets/brand/codex-template@2x.png",
  "/assets/brand/claude-template.png",
  "/assets/brand/grok-template.png",
  "/assets/brand/antigravity-icon.svg",
  "/assets/brand/copilot.svg",
  "/assets/brand/muse.svg",
  "/assets/pages/layout.css.js",
  "/assets/pages/component-styles/busy-spin.css.js",
  "/assets/pages/(task-workspace)/component-styles/file-list-heading.css.js",
  "/assets/pages/(task-workspace)/component-styles/file-header.css.js",
  "/assets/pages/layout.js",
  "/assets/pages/navigation-history.js",
  "/assets/pages/navigation-history/machine.js",
  "/assets/pages/navigation-history/policy.js",
  "/assets/pages/foreground-recovery.js",
  "/assets/pages/foreground-recovery/browser-signals.js",
  "/assets/pages/foreground-recovery/lifecycle.js",
  "/assets/pages/foreground-recovery/machine.js",
  "/assets/pages/foreground-recovery/diagnostics.js",
  "/assets/pages/pwa-update-feedback.js",
  "/assets/pages/pwa-update-feedback.locale.js",
  "/assets/pages/pwa-update-lifecycle.js",
  "/assets/pages/pwa-update-lifecycle/diagnostics.js",
  "/assets/pages/pwa-update-lifecycle/machine.js",
  "/assets/pages/pwa-update-lifecycle/runtime.js",
  "/assets/pages/components/build-mismatch-alert.css.js",
  "/assets/pages/components/build-mismatch-alert.js",
  "/assets/pages/components/update-dialog.css.js",
  "/assets/pages/components/update-dialog.js",
  "/assets/pages/components/update-result-dialog.css.js",
  "/assets/pages/components/update-result-dialog.js",
  "/assets/components/file-tree.css.js",
  "/assets/components/file-tree.js",
  "/assets/components/file-navigator.css.js",
  "/assets/components/file-navigator.js",
  "/assets/components/file-list.css.js",
  "/assets/components/file-list.js",
  "/assets/components/pane-resizer.css.js",
  "/assets/components/pane-resizer.js",
  "/assets/components/split-view.css.js",
  "/assets/components/split-view.js",
  "/assets/watch.js",
  "/assets/pages/(task-workspace)/settings/appearance/page.css.js",
  "/assets/pages/(task-workspace)/settings/appearance/page.js",
  "/assets/pages/(task-workspace)/settings/fonts/page.css.js",
  "/assets/pages/(task-workspace)/settings/fonts/page.js",
  "/assets/pages/(task-workspace)/settings/fonts/lifecycle.js",
  "/assets/pages/(task-workspace)/settings/keyboard/page.css.js",
  "/assets/pages/(task-workspace)/settings/keyboard/page.js",
  "/assets/pages/(task-workspace)/settings/files/page.css.js",
  "/assets/pages/(task-workspace)/settings/files/page.js",
  "/assets/pages/(task-workspace)/settings/language-servers/page.css.js",
  "/assets/pages/(task-workspace)/settings/language-servers/page.js",
  "/assets/pages/(task-workspace)/settings/language-servers/lifecycle.js",
  "/assets/pages/(task-workspace)/settings/notifications/page.css.js",
  "/assets/pages/(task-workspace)/settings/notifications/page.js",
  "/assets/pages/(task-workspace)/settings/notifications/lifecycle.js",
  "/assets/pages/(task-workspace)/settings/name-and-icon/page.css.js",
  "/assets/pages/(task-workspace)/settings/name-and-icon/page.js",
  "/assets/pages/(task-workspace)/settings/name-and-icon/lifecycle.js",
  "/assets/pages/(task-workspace)/settings/remote-access/page.css.js",
  "/assets/pages/(task-workspace)/settings/previews/page.css.js",
  "/assets/pages/(task-workspace)/settings/remote-access/page.js",
  "/assets/pages/(task-workspace)/settings/previews/page.js",
  "/assets/pages/(task-workspace)/settings/previews/components/proxy-port.css.js",
  "/assets/pages/(task-workspace)/settings/previews/components/proxy-port.js",
  "/assets/pages/(task-workspace)/settings/remote-access/tailscale.js",
  "/assets/pages/(task-workspace)/settings/voice/page.css.js",
  "/assets/pages/(task-workspace)/bots/voice-chat/page.css.js",
  "/assets/pages/(task-workspace)/bots/voice-chat/page.locale.js",
  "/assets/pages/(task-workspace)/bots/voice-chat/page.js",
  "/assets/pages/(task-workspace)/components/voice-chat/components/dial.css.js",
  "/assets/pages/(task-workspace)/components/voice-chat/components/dial.locale.js",
  "/assets/pages/(task-workspace)/components/voice-chat/components/dial.js",
  "/assets/pages/(task-workspace)/components/voice-chat.css.js",
  "/assets/pages/(task-workspace)/components/voice-chat.locale.js",
  "/assets/pages/(task-workspace)/components/voice-chat.js",
  "/assets/pages/(task-workspace)/settings/voice-chat/page.css.js",
  "/assets/pages/(task-workspace)/settings/voice-chat/page.locale.js",
  "/assets/pages/(task-workspace)/settings/voice-chat/page.js",
  "/assets/pages/(task-workspace)/voice-chat/audio.js",
  "/assets/pages/(task-workspace)/voice-chat/audio/live-speaker.js",
  "/assets/pages/(task-workspace)/voice-chat/audio/voice-worklet.js",
  "/assets/pages/(task-workspace)/voice-chat/audio/picture.js",
  "/assets/pages/(task-workspace)/voice-chat/model.locale.js",
  "/assets/pages/(task-workspace)/voice-chat/model.js",
  "/assets/pages/(task-workspace)/settings/voice/page.js",
  "/assets/pages/(task-workspace)/settings/voice/lifecycle.js",
  "/assets/pages/(task-workspace)/settings/decision-model/page.css.js",
  "/assets/pages/(task-workspace)/settings/decision-model/page.js",
  "/assets/pages/(task-workspace)/settings/decision-model/lifecycle.js",
  "/assets/pages/(task-workspace)/layout.css.js",
  "/assets/pages/(task-workspace)/layout.js",
  "/assets/pages/(task-workspace)/task-create-intent-event.js",
  "/assets/pages/(task-workspace)/language-servers.js",
  "/assets/keyboard-navigation.js",
  "/assets/scroll-scope.js",
  "/assets/keyboard-navigation/control.js",
  "/assets/keyboard-navigation/context.js",
  "/assets/keyboard-navigation/model.js",
  "/assets/keyboard-navigation/shortcuts.js",
  "/assets/keyboard-navigation/components/hud.css.js",
  "/assets/keyboard-navigation/components/hud.js",
  "/assets/keyboard-navigation/components/selector.css.js",
  "/assets/keyboard-navigation/components/selector.js",
  "/assets/keyboard-navigation/components/presentation.css.js",
  "/assets/keyboard-navigation/components/presentation.js",
  "/assets/keyboard-navigation/components/shortcut-list.css.js",
  "/assets/keyboard-navigation/components/shortcut-list.js",
  "/assets/keyboard-navigation/components/shortcut-dialog.css.js",
  "/assets/keyboard-navigation/components/shortcut-dialog.js",
  "/assets/action-hints.js",
  "/assets/action-hints/control.js",
  "/assets/action-hints/declarations.js",
  "/assets/action-hints/model.js",
  "/assets/action-hints/components/dialog.css.js",
  "/assets/action-hints/components/dialog.js",
  "/assets/pages/(task-workspace)/live-updates.js",
  "/assets/pages/(task-workspace)/live-updates/lifecycle.js",
  "/assets/pages/(task-workspace)/components/navigation.css.js",
  "/assets/pages/(task-workspace)/bots/components/navigator.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/bot-header.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/handoff-dialog.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/handoff-dialog.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/handoff-dialog.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/files/page.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/files/page.js",
  "/assets/pages/(task-workspace)/bots/(detail)/files/page.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/layout.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/layout.js",
  "/assets/pages/(task-workspace)/bots/(detail)/layout.locale.js",
  "/assets/pages/(task-workspace)/bots/layout.css.js",
  "/assets/pages/(task-workspace)/bots/layout.js",
  "/assets/pages/(task-workspace)/bots/layout.locale.js",
  "/assets/pages/(task-workspace)/bots/new/page.css.js",
  "/assets/pages/(task-workspace)/bots/new/page.js",
  "/assets/pages/(task-workspace)/bots/new/page.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/state.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/state.locale.js",
  "/assets/pages/(task-workspace)/bots/components/navigator.js",
  "/assets/pages/(task-workspace)/bots/components/navigator/reorder.js",
  "/assets/pages/(task-workspace)/bots/components/navigator.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/bot-header.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/bot-header.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/component-styles/labels.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/component-styles/list-item-button.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/graph.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/graph.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/graph.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/graph/components/minimap.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/graph/components/minimap.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/graph/components/minimap/projection.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/issue-dialog.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/issue-dialog.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/issue-dialog.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/list-item.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/list-item.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/task-state.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/task-state.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/task-state.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/tools.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/tools.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/components/tools.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/geometry.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/page.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/page.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/page.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/presentation.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/presentation.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/board/routing.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/run-outcome.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/run-outcome.css.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/run-outcome.locale.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-details.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-details.css.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-details.locale.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.css.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-dialog.locale.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.css.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar.locale.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/day.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/day.css.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/day.locale.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/month-picker.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/month-picker.css.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/components/month-picker.locale.js",
  "/assets/pages/(task-workspace)/bots/calendar/page.js",
  "/assets/pages/(task-workspace)/bots/calendar/page.css.js",
  "/assets/pages/(task-workspace)/bots/calendar/page.locale.js",
  "/assets/pages/(task-workspace)/bots/calendar/components/bot-filter.js",
  "/assets/pages/(task-workspace)/bots/calendar/components/bot-filter.css.js",
  "/assets/pages/(task-workspace)/bots/calendar/components/bot-filter.locale.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/month.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-calendar/month-read.js",
  "/assets/pages/(task-workspace)/bots/calendar/bot-choice.js",
  "/assets/pages/(task-workspace)/bots/schedule-days.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-items.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-items.css.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-items.locale.js",
  "/assets/pages/(task-workspace)/bots/components/(schedule)/schedule-items/open-item.js",
  "/assets/pages/(task-workspace)/bots/schedule-conditions.js",
  "/assets/pages/(task-workspace)/bots/schedule-read.js",
  "/assets/pages/(task-workspace)/bots/schedule-conditions.locale.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/bot-header/components/automation/history.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/bot-header/components/subscribed-tasks.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/bot-header/components/subscribed-tasks.css.js",
  "/assets/pages/(task-workspace)/bots/(detail)/components/bot-header/components/subscribed-tasks.locale.js",
  "/assets/pages/(task-workspace)/components/navigation.js",
  "/assets/pages/(task-workspace)/components/server-mark.css.js",
  "/assets/pages/(task-workspace)/components/server-mark.js",
  "/assets/pages/(task-workspace)/components/conversation-switcher-button.css.js",
  "/assets/pages/(task-workspace)/components/conversation-switcher-button.js",
  "/assets/pages/(task-workspace)/components/conversation-switcher-dialog.css.js",
  "/assets/pages/(task-workspace)/components/conversation-switcher-dialog.js",
  "/assets/pages/(task-workspace)/components/update-task-dialog.css.js",
  "/assets/pages/(task-workspace)/components/update-task-dialog.js",
  "/assets/pages/(task-workspace)/components/language-server-install-dialog.css.js",
  "/assets/pages/(task-workspace)/components/language-server-install-dialog.js",
  "/assets/pages/(task-workspace)/codex-status.js",
  "/assets/pages/(task-workspace)/codex-status/model.js",
  "/assets/pages/(task-workspace)/codex-status/lifecycle.js",
  "/assets/pages/(task-workspace)/codex-status/runtime-restart-lifecycle.js",
  "/assets/pages/(task-workspace)/codex-status/runtime-update-lifecycle.js",
  "/assets/pages/(task-workspace)/codex-status/components/runtime-restart-dialog.css.js",
  "/assets/pages/(task-workspace)/codex-status/components/runtime-restart-dialog.js",
  "/assets/pages/(task-workspace)/codex-status/components/runtime-update-dialog.css.js",
  "/assets/pages/(task-workspace)/codex-status/components/runtime-update-dialog.js",
  "/assets/pages/(task-workspace)/codex-status/components/reset-credit-dialog.css.js",
  "/assets/pages/(task-workspace)/codex-status/components/reset-credit-dialog.js",
  "/assets/pages/(task-workspace)/task-store-status.js",
  "/assets/pages/(task-workspace)/task-store-status/model.js",
  "/assets/pages/(task-workspace)/task-store-status/lifecycle.js",
  "/assets/pages/(task-workspace)/notes/components/document.css.js",
  "/assets/pages/(task-workspace)/notes/components/document.js",
  "/assets/pages/(task-workspace)/notes/components/info.css.js",
  "/assets/pages/(task-workspace)/notes/components/info.js",
  "/assets/pages/(task-workspace)/notes/components/info/components/copy-markdown.css.js",
  "/assets/pages/(task-workspace)/notes/components/info/components/copy-markdown.js",
  "/assets/pages/(task-workspace)/notes/components/info/components/copy-path.css.js",
  "/assets/pages/(task-workspace)/notes/components/info/components/copy-path.js",
  "/assets/pages/(task-workspace)/notes/components/info/components/download.css.js",
  "/assets/pages/(task-workspace)/notes/components/info/components/download.js",
  "/assets/pages/(task-workspace)/notes/components/navigator.css.js",
  "/assets/pages/(task-workspace)/notes/components/navigator.js",
  "/assets/pages/(task-workspace)/notes/layout.css.js",
  "/assets/pages/(task-workspace)/notes/layout.js",
  "/assets/pages/(task-workspace)/notes/layout/selection.js",
  "/assets/pages/(task-workspace)/notes/tree.js",
  "/assets/pages/(task-workspace)/notes/move-into-pane.js",
  "/assets/pages/(task-workspace)/settings/layout.css.js",
  "/assets/pages/(task-workspace)/settings/layout.js",
  "/assets/pages/(task-workspace)/settings/components/navigator.css.js",
  "/assets/pages/(task-workspace)/settings/components/navigator.js",
  "/assets/pages/(task-workspace)/settings/components/navigator/components/item.css.js",
  "/assets/pages/(task-workspace)/settings/components/navigator/components/item.js",
  "/assets/pages/(task-workspace)/settings/components/action-card.css.js",
  "/assets/pages/(task-workspace)/settings/components/action-card.js",
  "/assets/pages/(task-workspace)/settings/components/alert.css.js",
  "/assets/pages/(task-workspace)/settings/components/alert.js",
  "/assets/pages/(task-workspace)/settings/components/note.css.js",
  "/assets/pages/(task-workspace)/settings/components/note.js",
  "/assets/pages/(task-workspace)/settings/components/detail-list.css.js",
  "/assets/pages/(task-workspace)/settings/components/detail-list.js",
  "/assets/pages/(task-workspace)/settings/components/provider-list.css.js",
  "/assets/pages/(task-workspace)/settings/components/provider-list.js",
  "/assets/pages/(task-workspace)/settings/components/provider-list/components/key-dialog.css.js",
  "/assets/pages/(task-workspace)/settings/components/provider-list/components/key-dialog.js",
  "/assets/pages/(task-workspace)/settings/components/provider-list/components/key-removal-dialog.css.js",
  "/assets/pages/(task-workspace)/settings/components/provider-list/components/key-removal-dialog.js",
  "/assets/pages/(task-workspace)/settings/components/refresh-button.css.js",
  "/assets/pages/(task-workspace)/settings/components/refresh-button.js",
  "/assets/pages/(task-workspace)/settings/codex/page.css.js",
  "/assets/pages/(task-workspace)/settings/codex/page.js",
  "/assets/pages/(task-workspace)/settings/claude/page.css.js",
  "/assets/pages/(task-workspace)/settings/claude/page.js",
  "/assets/pages/(task-workspace)/settings/claude/display.js",
  "/assets/pages/(task-workspace)/settings/claude/lifecycle.js",
  "/assets/pages/(task-workspace)/settings/claude/components/update-dialog.css.js",
  "/assets/pages/(task-workspace)/settings/claude/components/update-dialog.js",
  "/assets/pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.css.js",
  "/assets/pages/(task-workspace)/settings/components/runtime/components/runtime-restart-dialog.js",
  "/assets/pages/(task-workspace)/settings/components/runtime.js",
  "/assets/pages/(task-workspace)/settings/components/runtime.css.js",
  "/assets/pages/(task-workspace)/settings/grok/page.css.js",
  "/assets/pages/(task-workspace)/settings/grok/page.js",
  "/assets/pages/(task-workspace)/settings/antigravity/page.js",
  "/assets/pages/(task-workspace)/settings/goose/page.js",
  "/assets/pages/(task-workspace)/settings/goose/components/model-tree.js",
  "/assets/pages/(task-workspace)/settings/antigravity/page.css.js",
  "/assets/pages/(task-workspace)/settings/goose/page.css.js",
  "/assets/pages/(task-workspace)/settings/goose/components/model-tree.css.js",
  "/assets/pages/(task-workspace)/settings/copilot/page.js",
  "/assets/pages/(task-workspace)/settings/muse/page.js",
  "/assets/pages/(task-workspace)/settings/copilot/page.css.js",
  "/assets/pages/(task-workspace)/settings/muse/page.css.js",
  "/assets/pages/(task-workspace)/settings/copilot/usage.js",
  "/assets/pages/(task-workspace)/settings/grok/display.js",
  "/assets/pages/(task-workspace)/settings/about/page.css.js",
  "/assets/pages/(task-workspace)/settings/about/page.js",
  "/assets/pages/(task-workspace)/tasks/layout.css.js",
  "/assets/pages/(task-workspace)/tasks/layout.js",
  "/assets/pages/(task-workspace)/open-settings-event.js",
  "/assets/pages/(task-workspace)/tasks/task-navigator-intent-event.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/layout.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/layout.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/layout/repository-surfaces.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/layout/review-cache.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/layout/routes.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/layout/subject.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/layout/terminal-navigation.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/task-detail-intent-event.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/task-detail-transport-change-event.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/layout.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/layout.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts/components/fork-dialog.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/conversation-shortcuts/components/fork-dialog.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/github-shortcuts.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/github-shortcuts.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/folder-recovery/control.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/summary.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(section)/components/summary.js",
  "/assets/pages/(task-workspace)/list-fold.js",
  "/assets/pages/(task-workspace)/list-reorder.js",
  "/assets/pages/(task-workspace)/runtime-state.js",
  "/assets/pages/(task-workspace)/task-identity.js",
  "/assets/pages/(task-workspace)/tasks/stream.js",
  "/assets/pages/(task-workspace)/tasks/stream/machine.js",
  "/assets/pages/(task-workspace)/task-events.js",
  "/assets/pages/(task-workspace)/task-format.js",
  "/assets/pages/(task-workspace)/tasks/task-list-model.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/components/attachments.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/components/attachments.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/components/command-hint.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/components/command-hint.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/components/command-menu.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/components/command-menu.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/components/context-usage.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/components/context-usage.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/picker-popover.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/components/model-picker.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/components/permission-picker.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/loading-ring.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/option-check.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-button.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-option.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/turn-options/component-styles/picker-popover.css.js",
  "/assets/pages/(task-workspace)/tasks/components/directory-field.css.js",
  "/assets/pages/(task-workspace)/tasks/components/directory-field.js",
  "/assets/pages/(task-workspace)/tasks/components/directory-field/control.js",
  "/assets/pages/(task-workspace)/tasks/components/directory-path.js",
  "/assets/pages/(task-workspace)/tasks/components/archived-delete-dialog.css.js",
  "/assets/pages/(task-workspace)/tasks/components/archived-delete-dialog.js",
  "/assets/pages/(task-workspace)/components/(conversation)/content-dialog.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/preview-dialog.js",
  "/assets/pages/(task-workspace)/components/preview-list.js",
  "/assets/pages/(task-workspace)/components/(conversation)/preview-dialog.css.js",
  "/assets/pages/(task-workspace)/components/preview-list.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/preview-dialog.locale.js",
  "/assets/pages/(task-workspace)/components/preview-list.locale.js",
  "/assets/pages/(task-workspace)/components/(conversation)/content-dialog.js",
  "/assets/pages/(task-workspace)/components/(conversation)/image-preview-dialog.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/image-preview-dialog.js",
  "/assets/pages/(task-workspace)/components/voice-level-meter.css.js",
  "/assets/pages/(task-workspace)/components/voice-level-meter.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/voice-input.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/voice-recorder.js",
  "/assets/pages/(task-workspace)/components/(conversation)/composer/voice-worklet.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/layout.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/layout.js",
  "/assets/pages/(task-workspace)/conversation-session.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/layout/archive.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/conversation.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/conversation/projection.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/detail-value.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/held-turn-choices.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/history.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/state.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/upload/paths.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/prompt-submission/discards.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/task-metadata.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/turn-interrupt.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/model.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/current-plan/components/document-dialog.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary.js",
  "/assets/pages/(task-workspace)/components/(conversation)/floating-conversation.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/floating-conversation.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/components/git-menu.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/components/git-menu.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/components/header.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/components/header.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/components/terminal-button.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/components/terminal-button.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions/language-servers.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/older-history.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/active-turn.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/active-turn.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message/components/suggested-prompts.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/assistant-message/components/suggested-prompts.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/message-attachments.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/user-message.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/changed-files.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/approval.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command/model.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/event-capsule.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/event-capsule.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/run-group/model.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/thinking.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call/model.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/runs.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice/components/broken-delete-dialog.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/follow-up-composer-dock.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/task-detail-notice.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/force-archive-dialog.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/handoff-dialog.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/task-fork-dialog.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/command-dialog.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/tool-call-dialog/components/tool-call-piece.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/agent-message-dialog.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown-preview-dialog.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/markdown.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/code-block/formatted-json.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/entries.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/event-rows.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/timeline/turn-rows.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/window.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/reading-position.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-pane/components/conversation/components/work-details.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/layout.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/layout.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/layout/paths.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/layout/route.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/layout/code-names.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/changes-reading.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/representations.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/branch-changes.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/branch-changes.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/selected-file/content.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/places.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/places.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list.css.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list/list-read.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list/move-list-item.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list/reorder.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list/components/section.css.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list/components/section.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.css.js",
  "/assets/pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.js",
  "/assets/pages/(task-workspace)/component-styles/clipped-name.css.js",
  "/assets/pages/(task-workspace)/component-styles/unseen-complete.css.js",
  "/assets/pages/(task-workspace)/unseen-complete.js",
  "/assets/pages/(task-workspace)/tasks/components/archived-task-list.css.js",
  "/assets/pages/(task-workspace)/tasks/components/archived-task-list.js",
  "/assets/pages/(task-workspace)/tasks/recovery/page.css.js",
  "/assets/pages/(task-workspace)/tasks/recovery/page.js",
  "/assets/pages/(task-workspace)/tasks/components/task-store-recovery.css.js",
  "/assets/pages/(task-workspace)/tasks/components/task-store-recovery.js",
  "/assets/pages/(task-workspace)/tasks/components/task-absence.css.js",
  "/assets/pages/(task-workspace)/tasks/components/task-absence.js",
  "/assets/component-styles/action-icon.css.js",
  "/assets/pages/(task-workspace)/tasks/components/navigator.css.js",
  "/assets/pages/(task-workspace)/tasks/components/navigator.js",
  "/assets/pages/(task-workspace)/tasks/components/task-create.css.js",
  "/assets/pages/(task-workspace)/tasks/components/task-create.js",
  "/assets/pages/(task-workspace)/tasks/new/page.css.js",
  "/assets/pages/(task-workspace)/tasks/new/page.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-status-chip.css.js",
  "/assets/pages/(task-workspace)/components/(conversation)/conversation-status-chip.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/layout.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/layout.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/layout.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/layout.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/page.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/page.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/compare/page.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(git)/compare/page.js",
  "/assets/components/git-compare-browser.css.js",
  "/assets/components/git-compare-browser.js",
  "/assets/components/git-compare-tree.css.js",
  "/assets/components/git-compare-tree.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/layout.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/terminal/page.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/terminal/page.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/terminal/page/connection.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/terminal/page/keyboard-inset.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/terminal/page/keys.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/terminal/page/model.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/terminal/components/special-keys.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/terminal/components/special-keys.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/layout.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/state.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-issue.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-issue.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/layout.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/layout.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/layout.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/layout.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/page.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/page.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/components/tree.css.js",
  "/assets/pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/files/components/tree.js",
  "/assets/components/file-viewer/components/audio-viewer.css.js",
  "/assets/components/file-viewer/components/audio-viewer.js",
  "/assets/components/file-viewer/components/code-name-menu.css.js",
  "/assets/components/file-viewer/components/code-name-menu.js",
  "/assets/components/file-viewer/components/code-viewer.css.js",
  "/assets/components/file-viewer/components/code-viewer.js",
  "/assets/components/file-viewer/components/code-viewer/components/minimap.css.js",
  "/assets/components/file-viewer/components/code-viewer/components/minimap.js",
  "/assets/components/file-viewer/components/code-viewer/components/minimap/bars.js",
  "/assets/components/file-viewer/components/diff-viewer.css.js",
  "/assets/components/file-viewer/components/diff-viewer.js",
  "/assets/components/file-viewer/components/video-viewer.css.js",
  "/assets/components/file-viewer/components/video-viewer.js",
  "/assets/components/file-viewer/components/visual-diff.css.js",
  "/assets/components/file-viewer/components/visual-diff.js",
  "/assets/components/file-viewer/components/visual-diff/difference.js",
  "/assets/components/file-viewer/components/zoom-control.css.js",
  "/assets/components/file-viewer/components/zoom-control.js",
  "/assets/components/file-viewer/components/details.css.js",
  "/assets/components/file-viewer/components/details.js",
  "/assets/components/copy-value.css.js",
  "/assets/components/copy-value.js",
  "/assets/components/file-viewer/syntax-spans.js",
  "/assets/components/file-viewer/code-names.js",
  "/assets/components/file-viewer/preview-files.js",
  "/assets/components/dom.js",
  "/assets/components/page-anchor.js",
  "/assets/components/viewer-zoom.js",
  "/assets/components/file-viewer.css.js",
  "/assets/components/file-viewer.js",
  "/assets/components/markdown-preview.css.js",
  "/assets/components/markdown-preview.js",
  "/assets/components/hwp-viewer.css.js",
  "/assets/components/hwp-viewer.js",
  "/assets/components/pdf-viewer.css.js",
  "/assets/components/pdf-viewer.js",
  "/assets/components/docx-viewer.css.js",
  "/assets/components/docx-viewer/components/document.css.js",
  "/assets/components/docx-viewer/components/document.js",
  "/assets/components/docx-viewer.js",
  "/assets/components/pptx-viewer.css.js",
  "/assets/components/pptx-viewer/components/document.css.js",
  "/assets/components/pptx-viewer/components/document.js",
  "/assets/components/pptx-viewer.js",
  "/assets/components/xlsx-viewer.css.js",
  "/assets/components/xlsx-viewer.js",
  "/assets/components/xlsx-viewer/window.js",
  "/assets/components/xlsx-viewer/workbook.js",
  "/assets/components/xlsx-viewer/components/sheet-tabs.css.js",
  "/assets/components/xlsx-viewer/components/sheet-tabs.js",
  "/assets/components/file-viewer-presentation.js",
  "/assets/components/icons.js",
  "/assets/components/drawn-refs.js",
  "/assets/components/form-dialog.css.js",
  "/assets/components/form-dialog.js",
  "/assets/components/loading-text.css.js",
  "/assets/components/loading-text.js",
  "/assets/components/pagination.css.js",
  "/assets/components/pagination.js",
  "/assets/components/pagination/components/button.css.js",
  "/assets/components/pagination/components/button.js",
  "/assets/components/segmented-control.css.js",
  "/assets/components/segmented-control.js",
  "/assets/components/select.css.js",
  "/assets/components/select.js",
  "/assets/components/terminal-view.css.js",
  "/assets/components/terminal-view.js",
  "/assets/components/terminal-view/touch-gesture.js",
  "/assets/components/terminal-view/word-range.js",
];

const APP_SHELL_ASSET_PATHS = new Set(APP_SHELL_ASSETS);

// This is a classic script, where TypeScript types `self` as a plain worker.
const worker = self as unknown as ServiceWorkerGlobalScope;

// Only work whose lifetime the application observes. A streamed response
// belongs to the browser once the handler has returned its headers.
const pendingUpdateWork = new Set<{
  name: string;
  started: number;
  pending: Promise<unknown>;
  notification?: NotificationOpenTrace;
}>();

type NoticePayload = Record<string, unknown>;

worker.addEventListener("install", (event) => {
  event.waitUntil(installShell());
});

worker.addEventListener("activate", (event) => {
  event.waitUntil(trackUpdateWork("activate", activatePreparedShell()));
});

worker.addEventListener("message", (event) => {
  if (event.data?.type === "caffold:get-update-work") {
    if (event.ports[0]) reportPendingWork(event.ports[0]);
    return;
  }
  if (event.data?.type === PRUNE_SHELL_CACHES_MESSAGE) {
    event.waitUntil(
      trackUpdateWork(
        "prune shell caches",
        pruneShellCachesWhenUnused(event.data.cacheNames),
      ),
    );
    return;
  }
  if (event.data?.type === GET_BUILD_ID_MESSAGE) {
    event.source?.postMessage(updateReadyMessage());
    return;
  }
  if (event.data?.type === "caffold:startup-ready") {
    observeNotificationStartup(event.source);
    event.waitUntil(prepareRegisteredShell());
    return;
  }
  if (event.data?.type === GET_STARTUP_MODULE_COUNT_MESSAGE) {
    // Voice Input and Voice Chat load their worklets on demand.
    event.ports[0]?.postMessage(
      APP_SHELL_ASSETS.filter(
        (path) => /\.m?js$/.test(path) && !path.endsWith("/voice-worklet.js"),
      ).length,
    );
    return;
  }
  if (event.data?.type === ACTIVATE_PREPARED_BUILD_MESSAGE) {
    event.waitUntil(worker.skipWaiting());
    if (Number.isSafeInteger(event.data.attempt)) {
      event.source?.postMessage({
        type: "caffold:skip-waiting-called",
        attempt: event.data.attempt,
        calledAt: Date.now(),
      });
    }
    return;
  }
  if (event.data?.type === CLAIM_PREPARED_BUILD_MESSAGE) {
    event.waitUntil(
      trackUpdateWork("claim clients", claimPreparedBuild(event.source)),
    );
  }
});

worker.addEventListener("push", (event) => {
  event.waitUntil(
    trackUpdateWork("push notification", showTaskNotification(event.data)),
  );
});

worker.addEventListener("notificationclick", (event) => {
  event.notification?.close();
  const trace = new NotificationOpenTrace();
  event.waitUntil(
    trackUpdateWork(
      "open notification",
      openNotificationRoute(event.notification?.data?.route, trace),
      trace,
    ),
  );
});

worker.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);
  if (
    url.origin !== worker.location.origin ||
    url.pathname.startsWith("/api/")
  ) {
    return;
  }

  if (
    url.pathname === "/" ||
    url.pathname === "/notes" ||
    url.pathname.startsWith("/notes/") ||
    url.pathname === "/settings" ||
    url.pathname.startsWith("/settings/") ||
    url.pathname === "/bots" ||
    url.pathname.startsWith("/bots/") ||
    url.pathname.startsWith("/workspaces/") ||
    url.pathname === "/tasks" ||
    url.pathname.startsWith("/tasks/")
  ) {
    if (
      request.mode === "navigate" &&
      request.destination === "document" &&
      event.resultingClientId
    ) {
      observeNotificationNavigation(request.url, event.resultingClientId);
    }

    // Only the server can select the registered document. If unreachable,
    // the generic copy has a retry action and never contains host settings.
    event.respondWith(
      request.mode === "navigate"
        ? fetch(request, {
            cache: "no-store",
            signal: AbortSignal.timeout(SHELL_NETWORK_TIMEOUT_MS),
          }).catch(() => activeShellFirst(request, "/"))
        : activeShellFirst(request, "/"),
    );
    return;
  }

  if (APP_SHELL_ASSET_PATHS.has(url.pathname)) {
    event.respondWith(activeShellFirst(request, url.pathname));
  }
});

// Fills this build's cache. A file an earlier build's cache holds is asked
// about by its tag, and that copy goes in when the server says it is
// unchanged, so an update downloads only what changed even when the browser
// no longer keeps its own copies. Each answer is stored as it arrives, since
// unread bodies hold their connections and would leave later requests waiting.
// A file that cannot be fetched discards the cache, leaving nothing half made.
async function installShell(): Promise<void> {
  const session = await fetch("/api/auth/session", {
    method: "HEAD",
    cache: "no-store",
  });
  const cache = await caches.open(CACHE_NAME);

  if (session.status === 401) {
    // An older worker can update before the first device is registered.
    for (const path of ["/", "/assets/icons/caffold.png"]) {
      await cache.put(path, await shellAssetResponse(path, []));
    }
    return;
  }
  if (!session.ok) throw new Error("Could not check device session");

  const previousCaches = await Promise.all(
    (await caches.keys())
      .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .reverse()
      .map((key) => caches.open(key)),
  );
  try {
    await Promise.all(
      APP_SHELL_ASSETS.map(async (path) => {
        await cache.put(
          path,
          await shellAssetResponse(path, path === "/" ? [] : previousCaches),
        );
      }),
    );
  } catch (error) {
    await caches.delete(CACHE_NAME);
    throw error;
  }
}

let preparing: Promise<void> | undefined;

async function prepareRegisteredShell() {
  const cache = await caches.open(CACHE_NAME);
  if (!(await cache.match("/")) || (await cache.match("/assets/app.js"))) {
    return;
  }

  preparing ??= installShell().finally(() => {
    preparing = undefined;
  });
  await preparing;
}

async function shellAssetResponse(
  path: string,
  previousCaches: Cache[],
): Promise<Response> {
  let previous: Response | undefined;
  let previousTag = "";
  for (const previousCache of previousCaches) {
    const copy = await previousCache.match(path);
    const tag = copy?.headers.get("ETag");
    if (copy && tag) {
      previous = copy;
      previousTag = tag;
      break;
    }
  }

  const response = previous
    ? await fetch(path, {
        cache: "no-store",
        headers: { "If-None-Match": previousTag },
      })
    : await fetch(
        path,
        path === "/" ? { credentials: "omit", cache: "no-store" } : undefined,
      );
  if (previous && response.status === 304) {
    return previous;
  }
  if (!response.ok) {
    throw new Error(
      `The app shell could not fetch ${path}: ${response.status}`,
    );
  }
  return response;
}

async function activeShellFirst(
  request: Request,
  cachePath: string,
): Promise<Response> {
  try {
    const cache = await trackUpdateWork(
      `cache.open ${cachePath}`,
      caches.open(CACHE_NAME),
    );
    const cached = await trackUpdateWork(
      `cache.match ${cachePath}`,
      cache.match(cachePath),
    );
    if (cached) return cached;
  } catch {
    // A browser that cannot read Cache Storage can still reach the host.
  }

  try {
    // A stalled body keeps the active worker busy during an update.
    return await trackUpdateWork(
      `fetch headers ${cachePath}`,
      fetch(request, {
        signal: AbortSignal.timeout(SHELL_NETWORK_TIMEOUT_MS),
      }),
    );
  } catch {
    const language = await trackUpdateWork(
      "read offline language",
      offlineDisplayLanguage(),
    );
    return new Response(WORKER_COPY[language].shellUnavailable, {
      status: 504,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Language": language,
      },
    });
  }
}

function reportPendingWork(port: MessagePort) {
  const now = performance.now();
  let remaining = 0;
  const work = Array.from(pendingUpdateWork, (operation) => {
    const { name, started, pending, notification } = operation;
    const label = `${name} (${Math.round(now - started)} ms)`;
    if (!notification) return label;

    // The port reports when the click stops waiting, even if the browser
    // has yet to return a WindowClient.
    notification.opening?.sample();
    const index = ++remaining;
    const finished = () => {
      const end = performance.now();
      port.postMessage({
        buildId: BUILD_ID,
        work: `${name} #${index} finished (${Math.round(end - started)} ms) ${notification.report(end)}`,
        watching: --remaining > 0,
      });
    };
    void pending.then(finished, finished);
    return `${label} #${index} ${notification.report(now)}`;
  });
  port.postMessage({
    buildId: BUILD_ID,
    work: work.join(", ") || "none observed",
    watching: remaining > 0,
  });
}

async function trackUpdateWork<T>(
  name: string,
  pending: Promise<T>,
  notification?: NotificationOpenTrace,
): Promise<T> {
  const operation = { name, started: performance.now(), pending, notification };
  pendingUpdateWork.add(operation);
  try {
    return await pending;
  } finally {
    pendingUpdateWork.delete(operation);
  }
}

async function offlineDisplayLanguage(): Promise<keyof typeof WORKER_COPY> {
  try {
    // host-locale.ts saves only the last language confirmed by this host.
    const response = await caches.match("/.caffold/display-language", {
      cacheName: "caffold-host-display-language",
    });
    const saved = await response?.text();
    if (isWorkerLanguage(saved)) return saved;
  } catch {
    // A browser with no readable host answer can still show the failure.
  }

  for (const tag of worker.navigator.languages) {
    const language = tag.toLowerCase().split("-")[0];
    if (isWorkerLanguage(language)) return language;
    if (language === "zh") {
      try {
        const { script } = new Intl.Locale(tag).maximize();
        if (script === "Hans") return "zh-Hans";
        if (script === "Hant") return "zh-Hant";
      } catch {
        // Ignore a malformed browser preference and try the next one.
      }
    }
  }
  return "en";
}

async function pruneShellCachesWhenUnused(cacheNames: unknown): Promise<void> {
  const [controlledClients, allClients] = await Promise.all([
    worker.clients.matchAll({ type: "window" }),
    worker.clients.matchAll({ type: "window", includeUncontrolled: true }),
  ]);
  const controlledIds = new Set(controlledClients.map((client) => client.id));
  if (allClients.some((client) => !controlledIds.has(client.id))) {
    return;
  }

  await Promise.all(
    (Array.isArray(cacheNames) ? cacheNames : [])
      .filter(
        (key) =>
          typeof key === "string" &&
          key.startsWith(CACHE_PREFIX) &&
          key !== CACHE_NAME,
      )
      .map((key) => caches.delete(key)),
  );
}

async function activatePreparedShell(): Promise<void> {
  const clients = await worker.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  for (const client of clients) {
    client.postMessage(updateReadyMessage());
  }
}

function updateReadyMessage() {
  return { type: UPDATE_READY_MESSAGE, buildId: BUILD_ID };
}

async function claimPreparedBuild(
  client: ExtendableMessageEvent["source"],
): Promise<void> {
  await worker.clients.claim();
  client?.postMessage({ type: UPDATE_CONTROLLED_MESSAGE, buildId: BUILD_ID });
}

async function showTaskNotification(
  data: PushMessageData | null,
): Promise<void> {
  let payload: NoticePayload | undefined;
  try {
    payload = data?.json();
  } catch {
    return;
  }
  if (!payload || typeof payload !== "object") {
    return;
  }

  if (payload.kind === "deviceRegistered") {
    if (typeof payload.tag !== "string" || !/^[\w-]{32}$/.test(payload.tag))
      return;

    await worker.registration.showNotification("Caffold", {
      body: pushCopy(payload.displayLocale).deviceRegistered,
      tag: payload.tag,
      icon: "/assets/icons/caffold.png",
      data: { route: "/settings/devices" },
    });
    return;
  }

  const notice = readNotice(payload);
  if (!notice) {
    return;
  }
  const { taskId, botId } = payload;
  if (taskId !== undefined && botId !== undefined) return;
  const route =
    botId === undefined
      ? conversationRoute("tasks", taskId)
      : conversationRoute("bots", botId);
  if (!route) {
    return;
  }

  // The tag is the Task's, so a newer notice takes the place of the one on
  // screen, and renotify alerts for it as for a new one. Chromium reads
  // renotify, which TypeScript's NotificationOptions leaves out.
  const options: NotificationOptions & { renotify: boolean } = {
    body: notice.body,
    tag: notice.tag,
    renotify: true,
    icon: "/icons/current/icon-192.png",
    badge: "/assets/icons/favicon-32.png",
    data: { route },
  };
  if (payload.displayLocale === "ar") {
    options.lang = "ar";
    options.dir = "rtl";
    await worker.registration.showNotification(
      `\u2068${notice.title}\u2069`,
      options,
    );
  } else {
    await worker.registration.showNotification(notice.title, options);
  }
}

// The classic worker can present an offline failure or a push while there
// are no app windows from which to load messages.
const WORKER_COPY = {
  en: {
    deviceRegistered: "New device registered",
    shellUnavailable: "Caffold app shell is unavailable.",
    completed: ["Completed", "Task completed"],
    failed: ["Failed", "Task failed"],
    interrupted: ["Interrupted", "Task interrupted"],
    approval: "Approval required",
  },
  ko: {
    deviceRegistered: "새 기기가 등록되었습니다",
    shellUnavailable: "Caffold 앱을 불러올 수 없습니다.",
    completed: ["완료", "작업 완료"],
    failed: ["실패", "작업 실패"],
    interrupted: ["중단됨", "작업 중단됨"],
    approval: "승인 필요",
  },
  ja: {
    deviceRegistered: "新しいデバイスが登録されました",
    shellUnavailable: "Caffold アプリを読み込めません。",
    completed: ["完了", "タスクが完了しました"],
    failed: ["失敗", "タスクが失敗しました"],
    interrupted: ["中断", "タスクが中断されました"],
    approval: "承認が必要です",
  },
  es: {
    deviceRegistered: "Nuevo dispositivo registrado",
    shellUnavailable: "No se pudo cargar Caffold.",
    completed: ["Completada", "Tarea completada"],
    failed: ["Fallida", "La tarea ha fallado"],
    interrupted: ["Interrumpida", "Tarea interrumpida"],
    approval: "Se requiere aprobación",
  },
  "zh-Hans": {
    deviceRegistered: "已注册新设备",
    shellUnavailable: "无法加载 Caffold。",
    completed: ["已完成", "任务已完成"],
    failed: ["失败", "任务失败"],
    interrupted: ["已中断", "任务已中断"],
    approval: "需要审批",
  },
  "zh-Hant": {
    deviceRegistered: "已註冊新裝置",
    shellUnavailable: "無法載入 Caffold。",
    completed: ["已完成", "任務已完成"],
    failed: ["失敗", "任務失敗"],
    interrupted: ["已中斷", "任務已中斷"],
    approval: "需要核准",
  },
  pt: {
    deviceRegistered: "Novo dispositivo registrado",
    shellUnavailable: "Não foi possível carregar o Caffold.",
    completed: ["Concluída", "Tarefa concluída"],
    failed: ["Falha", "A tarefa falhou"],
    interrupted: ["Interrompida", "Tarefa interrompida"],
    approval: "Aprovação necessária",
  },
  fr: {
    deviceRegistered: "Nouvel appareil enregistré",
    shellUnavailable: "Impossible de charger Caffold.",
    completed: ["Terminée", "Tâche terminée"],
    failed: ["Échec", "La tâche a échoué"],
    interrupted: ["Interrompue", "Tâche interrompue"],
    approval: "Approbation requise",
  },
  de: {
    deviceRegistered: "Neues Gerät registriert",
    shellUnavailable: "Caffold konnte nicht geladen werden.",
    completed: ["Abgeschlossen", "Aufgabe abgeschlossen"],
    failed: ["Fehlgeschlagen", "Aufgabe fehlgeschlagen"],
    interrupted: ["Unterbrochen", "Aufgabe unterbrochen"],
    approval: "Genehmigung erforderlich",
  },
  it: {
    deviceRegistered: "Nuovo dispositivo registrato",
    shellUnavailable: "Impossibile caricare Caffold.",
    completed: ["Completata", "Attività completata"],
    failed: ["Non riuscita", "L'attività non è riuscita"],
    interrupted: ["Interrotta", "Attività interrotta"],
    approval: "Approvazione richiesta",
  },
  ru: {
    deviceRegistered: "Зарегистрировано новое устройство",
    shellUnavailable: "Не удалось загрузить Caffold.",
    completed: ["Завершена", "Задача завершена"],
    failed: ["Ошибка", "Ошибка при выполнении задачи"],
    interrupted: ["Прервана", "Задача прервана"],
    approval: "Требуется разрешение",
  },
  ar: {
    deviceRegistered: "تم تسجيل جهاز جديد",
    shellUnavailable: "تعذّر تحميل Caffold.",
    completed: ["اكتملت", "اكتملت المهمة"],
    failed: ["فشلت", "فشلت المهمة"],
    interrupted: ["توقفت", "توقفت المهمة"],
    approval: "الموافقة مطلوبة",
  },
} satisfies Record<
  string,
  {
    deviceRegistered: string;
    shellUnavailable: string;
    completed: [string, string];
    failed: [string, string];
    interrupted: [string, string];
    approval: string;
  }
>;

function isWorkerLanguage(value: unknown): value is keyof typeof WORKER_COPY {
  return typeof value === "string" && Object.hasOwn(WORKER_COPY, value);
}

function pushCopy(locale: unknown) {
  return WORKER_COPY[isWorkerLanguage(locale) ? locale : "en"];
}

function readNotice(payload: NoticePayload) {
  const taskName = safeTaskName(payload.taskName);
  const tag = typeof payload.tag === "string" ? payload.tag : "";
  if (!safeNotificationTag(tag) || taskName === null) {
    return null;
  }
  const title = taskName || "Caffold";
  if (payload.kind === ACTION_REQUIRED_KIND) {
    return { tag, title, body: pushCopy(payload.displayLocale).approval };
  }
  if (payload.kind === AGENT_MESSAGE_KIND) {
    const message = payload.message;
    if (typeof message !== "string" || !message.trim()) return null;
    const body =
      payload.displayLocale === "ar" ? `\u2068${message}\u2069` : message;
    return { tag, title, body };
  }

  const turnId = typeof payload.turnId === "string" ? payload.turnId : "";
  if (
    !safeTaskId(turnId) ||
    (payload.status !== "completed" &&
      payload.status !== "failed" &&
      payload.status !== "interrupted")
  ) {
    return null;
  }
  const [status, taskStatus] = pushCopy(payload.displayLocale)[payload.status];
  const preview =
    payload.status === "completed"
      ? readAnswerPreview(payload.answerPreview, payload.displayLocale)
      : null;
  return {
    tag,
    title,
    body: preview ?? (taskName ? status : taskStatus),
  };
}

function readAnswerPreview(answer: unknown, locale: unknown): string | null {
  if (typeof answer !== "string" || typeof Intl.Segmenter !== "function") {
    return null;
  }
  const preview = answer.trim();
  if (!preview) {
    return null;
  }

  const maxBodyLength = 100;
  const wordBoundaryWindow = 8;
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const graphemes = [...segmenter.segment(preview)];
  let excerpt = preview;
  if (graphemes.length > maxBodyLength) {
    const cutoff = maxBodyLength - 1;
    const limit = graphemes[cutoff].index;
    const nearbyStart =
      graphemes[Math.max(0, cutoff - wordBoundaryWindow)].index;
    const word = new Intl.Segmenter(undefined, { granularity: "word" })
      .segment(preview)
      .containing(limit);
    const end =
      word?.isWordLike && word.index >= nearbyStart ? word.index : limit;
    excerpt = `${preview.slice(0, end).trimEnd()}…`;
  }
  return locale === "ar" ? `\u2068${excerpt}\u2069` : excerpt;
}

function safeNotificationTag(tag: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(tag);
}

// The bounded name, "" when the notice carries none, and null when it carries
// one that no notification should show.
function safeTaskName(taskName: unknown): string | null {
  if (typeof taskName !== "string" || !taskName.trim()) {
    return "";
  }
  const name = [...taskName.trim()].slice(0, 120).join("");
  return [...name].some((character) => isControlCharacter(character))
    ? null
    : name;
}

// An open window is focused and told which route to apply, because loading the
// route into that window would discard the workspace state it still holds.
async function openNotificationRoute(
  route: unknown,
  trace: NotificationOpenTrace,
): Promise<void> {
  const safeRoute = safeNotificationRoute(route);
  if (!safeRoute) {
    return;
  }

  let targets: WindowClient[];
  trace.begin("matchAll");
  try {
    targets = await notificationTargets(safeRoute);
    trace.finish(`ok, candidates=${targets.length}`);
  } catch (error) {
    trace.failed(error);
    throw error;
  }

  for (const [index, client] of targets.entries()) {
    trace.begin(
      `focus ${index + 1}/${targets.length} ${client.visibilityState} focused=${client.focused}`,
    );
    try {
      await client.focus();
      trace.finish("ok");
      trace.begin("postMessage");
      client.postMessage({
        type: NOTIFICATION_ACTIVATION_MESSAGE,
        route: safeRoute,
      });
      trace.finish("sent");
      return;
    } catch (error) {
      // The client may have closed between enumeration and focus.
      trace.failed(error);
    }
  }

  trace.begin("openWindow");
  const report = new NotificationWindowReport(trace.click, targets.length);
  const outcome = await new Promise<string>((release) => {
    const wait = new NotificationWindowWait(safeRoute, report, release);
    trace.opening = wait;
    void openWindowOnce(safeRoute).then((result) =>
      wait.receive({ type: "settled", result }),
    );
  });
  trace.finish(outcome);
  await report.save();
}

type WindowWaitState =
  | { phase: "opening"; url: string }
  | { phase: "navigating"; url: string; clientId: string }
  | { phase: "released" };

type WindowObservation =
  | { type: "navigation"; clientId: string }
  | { type: "startup"; url: string; clientId: string }
  | { type: "settled"; result: string };

// opening → navigating on one unambiguous navigation
// navigating → released on startup of that same top-level document
// opening or navigating → released on API settlement
// A late API result only refines the report. No edge opens a second window.
class NotificationWindowWait {
  private state: WindowWaitState;

  constructor(
    route: string,
    private readonly report: NotificationWindowReport,
    private readonly release: (outcome: string) => void,
  ) {
    this.state = {
      phase: "opening",
      url: new URL(route, worker.location.origin).href,
    };
  }

  matches(url: string) {
    return this.state.phase !== "released" && this.state.url === url;
  }

  receive(event: WindowObservation) {
    const state = this.state;
    const at = this.report.elapsed();
    switch (event.type) {
      case "navigation":
        if (state.phase !== "opening") return;
        this.state = {
          phase: "navigating",
          url: state.url,
          clientId: event.clientId,
        };
        this.report.navigation = at;
        void this.report.save();
        return;
      case "startup":
        if (
          state.phase !== "navigating" ||
          state.clientId !== event.clientId ||
          state.url !== event.url
        ) {
          return;
        }
        this.state = { phase: "released" };
        this.report.startup = at;
        this.release("outcome unobserved, document started");
        return;
      case "settled":
        this.report.api = { result: event.result, at };
        if (state.phase === "released") {
          void this.report.save();
          return;
        }
        this.state = { phase: "released" };
        this.release(event.result);
    }
  }

  sample() {
    if (this.state.phase === "released" || this.report.sampled !== undefined) {
      return;
    }
    this.report.sampled = this.report.elapsed();
    void this.report.save();
  }
}

async function openWindowOnce(route: string) {
  try {
    return (await worker.clients.openWindow(route)) ? "ok" : "null";
  } catch (error) {
    return notificationFailure(error);
  }
}

function observeNotificationNavigation(url: string, clientId: string) {
  const matches = Array.from(
    pendingUpdateWork,
    (work) => work.notification?.opening,
  ).filter((wait) => wait?.matches(url));
  if (matches.length === 1) {
    matches[0]?.receive({ type: "navigation", clientId });
  }
}

function observeNotificationStartup(source: ExtendableMessageEvent["source"]) {
  if (
    !source ||
    !("type" in source) ||
    source.type !== "window" ||
    source.frameType !== "top-level"
  ) {
    return;
  }
  for (const { notification } of pendingUpdateWork) {
    notification?.opening?.receive({
      type: "startup",
      url: source.url,
      clientId: source.id,
    });
  }
}

// Relative times belong to one click. Neither the URL nor a client ID is
// part of the persisted record.
class NotificationWindowReport {
  private readonly called: number;
  navigation?: number;
  startup?: number;
  sampled?: number;
  api?: { result: string; at: number };

  constructor(
    private readonly click: NotificationOpenTrace["click"],
    private readonly candidates: number,
  ) {
    this.called = this.elapsed();
  }

  elapsed() {
    return Math.round(performance.now() - this.click.started);
  }

  save() {
    const { navigation, startup, sampled, api } = this;
    if (
      startup === undefined &&
      sampled === undefined &&
      (!api || api.result === "ok")
    ) {
      return;
    }

    const wait =
      startup !== undefined
        ? `document startup +${startup}ms`
        : api
          ? "API"
          : "pending";
    const detail = [
      this.click.time,
      `candidates=${this.candidates}`,
      `openWindow +${this.called}ms`,
      navigation !== undefined && `navigation +${navigation}ms`,
      sampled !== undefined && `delayed handoff +${sampled}ms`,
      `wait: ${wait}`,
      api ? `API: ${api.result} +${api.at}ms` : "API: unobserved",
    ]
      .filter(Boolean)
      .join(", ");
    return saveNotificationReport(this.click.sequence, detail);
  }
}

// One slot survives a worker replacement, even for a click without a window.
// Serialize updates so an earlier sample cannot overwrite its final outcome.
let clickSequence = 0;
let latestReportedClick = 0;
let reportWrite = Promise.resolve();

function saveNotificationReport(sequence: number, detail: string) {
  if (sequence < latestReportedClick) return;
  latestReportedClick = sequence;
  reportWrite = reportWrite
    .then(async () => {
      if (sequence !== latestReportedClick) return;
      const cache = await caches.open("caffold-notification-diagnostics");
      await cache.put("/.caffold/notification-open", new Response(detail));
    })
    .catch(() => {
      // Diagnostic storage can be unavailable.
    });

  // Give the last observation a chance to survive immediate takeover.
  // Stalled storage must not hold up the update itself.
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 250);
    void reportWrite.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

class NotificationOpenTrace {
  readonly click = {
    sequence: ++clickSequence,
    time: new Date().toISOString(),
    started: performance.now(),
  };
  opening?: NotificationWindowWait;
  private readonly steps: string[] = [];
  private stage = "";
  private since = 0;

  begin(stage: string) {
    this.stage = stage;
    this.since = performance.now();
  }

  finish(result: string) {
    this.steps.push(this.describe(result, performance.now()));
    this.stage = "";
  }

  failed(error: unknown) {
    this.finish(notificationFailure(error));
  }

  report(now: number) {
    const steps = [...this.steps];
    if (this.stage) steps.push(this.describe("pending", now));
    return steps.join(" -> ");
  }

  private describe(result: string, now: number) {
    return `${this.stage} ${result} (${Math.round(now - this.since)} ms)`;
  }
}

// Only known exception names may enter diagnostics.
function notificationFailure(error: unknown) {
  const name = (error as { name?: unknown } | null)?.name;
  switch (name) {
    case "NotFoundError":
    case "NetworkError":
    case "InvalidAccessError":
    case "InvalidStateError":
    case "SecurityError":
    case "AbortError":
    case "NotAllowedError":
    case "TypeError":
      return `failed ${name}`;
    default:
      return "failed";
  }
}

// Prefer a window already showing the conversation.
async function notificationTargets(route: string): Promise<WindowClient[]> {
  const windows = (
    await worker.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    })
  ).filter((client) => sameOriginClient(client.url));
  return [
    ...windows.filter((client) => clientShowsConversation(client.url, route)),
    ...windows.filter((client) => !clientShowsConversation(client.url, route)),
  ];
}

function safeNotificationRoute(route: unknown): string {
  if (typeof route !== "string") {
    return "";
  }
  if (route === "/settings/devices") return route;
  // Accept only the exact path the worker stores on the notification.
  const match = route.match(/^\/(tasks|bots)\/([^/]+)$/);
  if (!match) {
    return "";
  }
  try {
    const path = conversationRoute(
      match[1] === "bots" ? "bots" : "tasks",
      decodeURIComponent(match[2]),
    );
    return path === route ? path : "";
  } catch {
    return "";
  }
}

function conversationRoute(tab: "tasks" | "bots", id: unknown): string {
  if (typeof id !== "string" || id === "new" || !safeTaskId(id)) return "";
  return `/${tab}/${encodeURIComponent(id)}`;
}

function safeTaskId(value: string): boolean {
  const characters = [...value];
  return (
    characters.length > 0 &&
    characters.length <= 256 &&
    value !== "." &&
    value !== ".." &&
    !/\p{Surrogate}/u.test(value) &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !characters.some((character) => isControlCharacter(character))
  );
}

function isControlCharacter(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

function clientShowsConversation(clientUrl: string, route: string): boolean {
  try {
    const url = new URL(clientUrl);
    return (
      url.origin === worker.location.origin &&
      (url.pathname === route || url.pathname.startsWith(`${route}/`))
    );
  } catch {
    return false;
  }
}

function sameOriginClient(clientUrl: string): boolean {
  try {
    return new URL(clientUrl).origin === worker.location.origin;
  } catch {
    return false;
  }
}
