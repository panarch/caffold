import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const frontendRoot = fileURLToPath(new URL("../../", import.meta.url));
const e2eSupportRoot = fileURLToPath(new URL("../e2e/support/", import.meta.url));

const conversationOwners = new Set([
  "components/markdown-preview.css",
  "pages/(task-workspace)/tasks/components/composer.css",
  // A command's arguments sit over the prompt in its size.
  "pages/(task-workspace)/tasks/components/composer/components/command-hint.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/approval.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/assistant-message.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/thinking.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/work-details.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/markdown.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/user-message.css",
  "pages/(task-workspace)/tasks/(detail)/(github)/(issues)/detail/page.css",
  "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.css",
  "pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.css",
  "pages/(task-workspace)/settings/appearance/page.css",
  "settings.ts",
  "styles.css",
]);

const codeOwners = new Set([
  "components/file-viewer/components/code-viewer.css",
  "components/file-viewer/components/diff-viewer.css",
  "components/markdown-preview.css",
  "components/terminal-view.ts",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/approval.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/changed-files.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/command.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/run-group.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/command-dialog.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/tool-call-dialog.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/tool-call.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/markdown.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/code-block.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/work-details.css",
  "pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.css",
  "pages/(task-workspace)/tasks/(detail)/(github)/components/task-start-dialog/components/github-pull.css",
  "pages/(task-workspace)/tasks/(detail)/(review)/components/places.css",
  "pages/(task-workspace)/settings/appearance/page.css",
  "settings.ts",
  "styles.css",
]);

const typefaceOwners = new Set([
  "action-hints/components/dialog.css",
  "caffold-element/base.css",
  "components/file-viewer/components/code-viewer.css",
  "components/file-viewer/components/diff-viewer.css",
  "components/docx-viewer/components/document.css",
  "components/file-tree.css",
  "components/markdown-preview.css",
  "components/pptx-viewer/components/document.css",
  "components/terminal-view.ts",
  "components/xlsx-viewer.css",
  "fonts.ts",
  "keyboard-navigation/components/selector.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/markdown.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/code-block.css",
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.css",
  // Mermaid draws its labels with the interface font this browser applied.
  "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/mermaid-preview-dialog/components/mermaid-diagram.ts",
  "pages/(task-workspace)/tasks/(detail)/(github)/components/markdown.css",
  // An agent command: the prompt that runs it, its name, and its arguments.
  "pages/(task-workspace)/tasks/components/composer.css",
  "pages/(task-workspace)/tasks/components/composer/components/command-hint.css",
  "pages/(task-workspace)/tasks/components/composer/components/command-menu.css",
  "pages/(task-workspace)/settings/appearance/page.css",
  "pages/(task-workspace)/settings/fonts/page.css",
  "styles.css",
]);

test("legacy appearance writers and selectors stay removed", () => {
  const sources = frontendSources();
  const forbidden = [
    "--code-viewer-font-size",
    "--task-detail-font-size",
    "--task-detail-meta-size",
    "--task-detail-heading-size",
    "--task-detail-line-height",
    "--task-detail-composer-min-height",
    "--task-detail-composer-max-height",
    "data-file-tree-size",
    "data-code-size",
    "data-task-list-size",
    "data-task-detail-size",
    "setFileTreeSize",
    "setCodeSize",
    "setTaskListSize",
    "setTaskDetailSize",
    "FILE_TREE_SIZES",
    "CODE_SIZES",
    "TASK_LIST_SIZES",
    "TASK_DETAIL_SIZES",
  ];

  for (const [path, source] of sources) {
    for (const value of forbidden) {
      assert.equal(
        source.includes(value),
        false,
        `${path} must not restore legacy appearance contract ${value}`,
      );
    }
  }
});

test("conversation and code tokens stay within semantic content owners", () => {
  const sources = frontendSources();

  assert.deepEqual(
    tokenConsumers(sources, /--conversation-(?:font-size|line-height)/),
    [...conversationOwners].sort(),
  );
  assert.deepEqual(
    tokenConsumers(sources, /--code-(?:font-size|line-height)/),
    [...codeOwners].sort(),
  );
});

test("UI and code typeface roles stay within semantic owners", () => {
  const sources = frontendSources();

  assert.deepEqual(
    tokenConsumers(sources, /--font-(?:ui|code)/),
    [...typefaceOwners].sort(),
  );
  assert.equal(
    sources.some(([, source]) => source.includes("--font-mono")),
    false,
    "The legacy shared typeface token must not collapse UI and code roles",
  );
});

test("keyboard hint badges share the code typeface wherever they appear", () => {
  for (const [path, selector] of [
    ["action-hints/components/dialog.css", ".action-hint-badge {"],
    [
      "keyboard-navigation/components/selector.css",
      ".scroll-surface-selector-badge {",
    ],
  ]) {
    assert.match(
      cssBlock(readFrontend(path), selector),
      /font-family: var\(--font-code\);/,
      path,
    );
  }
});

test("mobile interaction policies fix the page scale", () => {
  const root = readFrontend("styles.css");
  const index = readFrontend("index.html");

  assert.match(cssBlock(root, "html {"), /touch-action: manipulation/);
  assert.match(
    index,
    /<meta\s+name="viewport"\s+content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no"/,
    "The viewport fixes the page scale, so touch devices do not zoom the page",
  );
});

test("the document root keeps mobile browsers from resizing text", () => {
  const block = cssBlock(readFrontend("styles.css"), "html {");

  assert.match(block, /-webkit-text-size-adjust: 100%/i);
  assert.match(block, /(?:^|\n)\s*text-size-adjust: 100%/i);
});

test("color roles keep neutral chrome, interactions, and semantic feedback separate", () => {
  const root = readFrontend("styles.css");
  for (const token of [
    "--bg",
    "--surface-muted",
    "--surface-subtle",
    "--border-subtle",
    "--focus-ring",
    "--control-fg",
    "--control-selected-fg",
    "--tap-highlight-color",
    "--row-hover-bg",
    "--control-hover-bg",
    "--selection-bg",
    "--link-fg",
    "--primary-action-fg",
    "--primary-action-bg",
    "--primary-action-border",
    "--success",
    "--warning",
    "--danger",
    "--diff-added-bg",
    "--diff-removed-bg",
    "--border",
    "--text",
    "--code-gutter",
    "--selection-indicator",
  ]) {
    assert.match(root, new RegExp(`${token}:`));
  }
  assert.match(
    root,
    /html\s*\{[\s\S]*-webkit-tap-highlight-color: var\(--tap-highlight-color\)/,
    "Touch feedback must stay visible and use the shared neutral highlight role",
  );
  assert.doesNotMatch(
    root,
    /-webkit-tap-highlight-color:\s*transparent/,
    "Touch feedback must not be removed for visual styling",
  );
  assert.doesNotMatch(
    root,
    /--activity-fg:/,
    "Progress spinners must use neutral control color rather than a green activity role",
  );
  assert.match(
    readFrontend("pages/(task-workspace)/tasks/components/task-status-chip.css"),
    /\[data-status="running"\][\s\S]*color: var\(--control-fg\)/,
    "Task status chips must keep progress spinners neutral",
  );
  assert.doesNotMatch(
    root,
    /--accent(?:-strong|-soft|-border)?:/,
    "The generic accent palette must not collapse semantic color roles",
  );

  for (const [path, source] of frontendSources()) {
    assert.doesNotMatch(
      source,
      /var\(--accent(?:-strong|-soft|-border)?\)/,
      `${path} must consume a color token named for its semantic role`,
    );
  }

  const selectedOwners = [
    "components/file-tree.css",
    "pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.css",
    "pages/(task-workspace)/settings/appearance/page.css",
  ];
  for (const path of selectedOwners) {
    assert.match(
      readFrontend(path),
      /background: var\(--selection-bg\)/,
      `${path} must use the selection role instead of the accent palette directly`,
    );
  }

  for (const path of [
    "pages/(task-workspace)/tasks/(detail)/(github)/(issues)/list/page.css",
    "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.css",
  ]) {
    assert.match(
      readFrontend(path),
      /var\(--selection-indicator\)/,
      `${path} must keep generic selection indicators neutral`,
    );
  }

  assert.match(
    readFrontend("components/pane-resizer.css"),
    /background: var\(--resizer-hover-bg\)/,
    "The shared pane resizer must use the neutral resizer interaction role",
  );

  const diffViewer = readFrontend("components/file-viewer/components/diff-viewer.css");
  assert.match(diffViewer, /background: var\(--diff-added-bg\)/);
  assert.match(diffViewer, /background: var\(--diff-removed-bg\)/);
});

test("structural shadows separate fixed regions from floating elevation", () => {
  const sources = frontendSources();
  const root = readFrontend("styles.css");

  assert.match(
    root,
    /--structural-shadow-panel: 0 4px 18px rgb\(var\(--shadow-rgb\) \/ 6%\)/,
  );
  assert.match(
    root,
    /--structural-shadow-block-end: 0 3px 10px rgb\(var\(--shadow-rgb\) \/ 3%\)/,
  );
  assert.match(
    root,
    /--structural-shadow-block-start: 0 -6px 20px rgb\(var\(--shadow-rgb\) \/ 8%\)/,
  );
  assert.match(
    root,
    /--structural-shadow-inline-end: linear-gradient\([\s\S]*to right,[\s\S]*rgb\(var\(--shadow-rgb\) \/ 2\.5%\) 0%,[\s\S]*rgb\(var\(--shadow-rgb\) \/ 1\.25%\) 35%,[\s\S]*rgb\(var\(--shadow-rgb\) \/ 0\.5%\) 70%,[\s\S]*transparent 100%[\s\S]*\)/,
  );
  assert.deepEqual(
    tokenConsumers(sources, /var\(--structural-shadow-panel\)/),
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/current-plan.css",
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/current-plan/components/document-dialog.css",
      "pages/(task-workspace)/tasks/components/composer.css",
      "pages/layout.css",
    ],
  );
  assert.deepEqual(
    tokenConsumers(sources, /var\(--floating-shadow-panel\)/),
    [
      "pages/(task-workspace)/components/navigation.css",
      "pages/(task-workspace)/tasks/(detail)/components/floating-conversation.css",
    ],
  );
  assert.deepEqual(
    tokenConsumers(sources, /var\(--structural-shadow-block-end\)/),
    [
      "pages/(task-workspace)/notes/components/document.css",
      "pages/(task-workspace)/notes/components/navigator.css",
      "pages/(task-workspace)/settings/components/navigator.css",
      "pages/(task-workspace)/settings/layout.css",
      "pages/(task-workspace)/tasks/(detail)/components/header.css",
      "pages/(task-workspace)/tasks/components/navigator.css",
      "pages/(task-workspace)/tasks/components/task-absence.css",
      "pages/(task-workspace)/tasks/new/page.css",
      "pages/(task-workspace)/tasks/recovery/page.css",
    ],
  );
  assert.deepEqual(
    tokenConsumers(sources, /var\(--structural-shadow-block-start\)/),
    ["pages/(task-workspace)/tasks/components/composer.css"],
  );
  assert.deepEqual(
    tokenConsumers(sources, /var\(--structural-shadow-inline-end\)/),
    [
      "pages/(task-workspace)/layout.css",
    ],
  );

  const taskWorkspace = readFrontend("pages/(task-workspace)/layout.css");
  cssBlockMatching(taskWorkspace, ".task-workspace-master-detail", [
    /position: relative/,
    /var\(--task-workspace-master-width, 380px\)/,
    /minmax\(520px, 1fr\)/,
  ]);
  cssBlockMatching(taskWorkspace, ".task-workspace-master-pane", [
    /overflow: visible/,
    /border-inline-end: var\(--task-workspace-master-pane-border-width\) solid\s+var\(--border\)/,
  ]);
  assert.doesNotMatch(
    cssBlock(taskWorkspace, ".task-workspace-master-pane"),
    /box-shadow/,
  );
  cssBlockMatching(taskWorkspace, ".task-workspace-master-pane::after", [
    /inset-block: 0/,
    /inset-inline-end: -1\.125rem/,
    /width: 1\.125rem/,
    /background: var\(--structural-shadow-inline-end\)/,
    /pointer-events: none/,
  ]);
  cssBlockMatching(
    taskWorkspace,
    ".task-workspace-master-detail > caffold-pane-resizer",
    [/inset-inline-start: var\(--task-workspace-master-width, 380px\)/],
  );
  assert.doesNotMatch(taskWorkspace, /border-right-color/);

  const composer = readFrontend("pages/(task-workspace)/tasks/components/composer.css");
  cssBlockMatching(composer, ".task-composer-panel", [
    /--task-composer-panel-shadow: var\(--structural-shadow-panel\)/,
    /box-shadow: var\(--task-composer-panel-shadow\)/,
  ]);
  cssBlockMatching(composer, ".task-follow-up-form .task-composer-panel", [
    /--task-composer-panel-shadow:\s+var\(--structural-shadow-block-start\),\s+var\(--structural-shadow-panel\)/,
  ]);
  assert.doesNotMatch(
    cssBlock(composer, ".task-composer.task-follow-up-form"),
    /box-shadow/,
  );
});

test("unseen completion attention blinks the marker without hiding it", () => {
  const mark = readFrontend(
    "pages/(task-workspace)/tasks/components/active-task-list/components/section/component-styles/unseen-complete.css",
  );
  const markView = readFrontend(
    "pages/(task-workspace)/tasks/components/active-task-list/components/section/unseen-complete.ts",
  );

  cssBlockMatching(mark, ":scope::before", [
    /animation: task-unseen-complete-blink 2\.4s ease-in-out infinite/,
    /animation-delay: var\(--task-unseen-attention-delay, 0ms\)/,
  ]);
  assert.match(
    mark,
    /@keyframes task-unseen-complete-blink[\s\S]*opacity: 1[\s\S]*opacity: 0\.35/,
  );
  assert.match(
    mark,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*:scope::before[\s\S]*animation: none[\s\S]*opacity: 1/,
  );
  assert.match(
    markView,
    /style="--task-unseen-attention-delay: \$\{attentionDelayMs\(threadId\)\}ms"/,
  );
});

test("busy elements turn through one registered spin with reduced-motion fallback", () => {
  const spin = readFrontend("pages/component-styles/busy-spin.css");
  assert.match(spin, /@keyframes caffold-busy-spin[\s\S]*transform: rotate\(360deg\)/);
  assert.match(spin, /:scope \{\s*animation: caffold-busy-spin 0\.8s linear infinite;\s*\}/);
  assert.match(
    spin,
    /@media \(prefers-reduced-motion: reduce\) \{\s*:scope \{\s*animation: none;\s*\}\s*\}/,
  );

  const declarations = [];
  for (const [path, source] of frontendSources()) {
    if (!/\.(?:js|ts)$/.test(path)) continue;
    for (const target of sharedStyleApplications(source, "busy-spin.css")) {
      declarations.push(`${path.replace(/\.(?:js|ts)$/, "")} ${target}`);
    }
  }
  // Each component names the target in its own root.
  assert.deepEqual(declarations.sort(), [
    "components/file-viewer/components/code-name-menu .code-name-menu-spinner",
    "pages/(task-workspace)/settings/components/refresh-button button.is-refreshing > span > .settings-refresh-icon",
    "pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page .log-fetch-button.is-fetching > .log-fetch-icon",
    "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions .task-detail-action-icon.is-busy",
    "pages/(task-workspace)/tasks/components/archived-task-list .task-archived-action-button.is-loading > .task-archived-action-icon",
    "pages/(task-workspace)/tasks/components/composer .task-primary-action-button.is-busy > .task-primary-action-icon",
    "pages/(task-workspace)/tasks/components/composer .task-voice-button.is-busy > .task-voice-icon",
    "pages/(task-workspace)/tasks/components/task-status-chip .task-status-spinner",
    "pages/(task-workspace)/tasks/components/task-turn-options/components/model-picker .task-picker-spinner",
    "pages/(task-workspace)/tasks/components/task-turn-options/components/permission-picker .task-picker-spinner",
    "pages/layout .app-foreground-recovery > .app-foreground-recovery-spinner",
  ]);

  for (const [path, source] of frontendSources()) {
    if (!path.endsWith(".css") || path === "pages/component-styles/busy-spin.css") continue;
    assert.doesNotMatch(source, /rotate\(360deg\)/, `${path} must turn through busySpin`);
  }
});

test("the loading phrase waits, fades in, and falls back to still text for reduced motion", () => {
  const loadingText = readFrontend("components/loading-text.css");

  assert.match(
    loadingText,
    /animation: caffold-loading-text-enter 150ms ease-out\s+var\(--loading-text-delay, 180ms\) backwards;/,
    "the phrase waits 180 ms unless its owner sets another wait",
  );
  assert.match(
    loadingText,
    /linear-gradient\([\s\S]*var\(--muted\)[\s\S]*var\(--text\)[\s\S]*var\(--muted\)[\s\S]*\)/,
  );
  assert.match(
    loadingText,
    /caffold-loading-text-enter 150ms ease-out var\(--loading-text-delay, 180ms\)\s+backwards,\s*caffold-loading-text-sweep 1\.8s linear var\(--loading-text-delay, 180ms\)\s+infinite;/,
  );
  assert.match(
    loadingText,
    /:host\(\[immediate\]\) \{\s*animation: caffold-loading-text-sweep 1\.8s linear infinite;/,
    "an owner that already waited shows the phrase at once",
  );
  assert.match(
    loadingText,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*background-image: none;[\s\S]*animation: caffold-loading-text-enter 1ms step-end\s+var\(--loading-text-delay, 180ms\) backwards;[\s\S]*:host\(\[immediate\]\) \{\s*animation: none;/,
  );
  assert.doesNotMatch(
    loadingText,
    /font-size|font-family/,
    "the phrase takes its Interface text size from where it is placed",
  );
});

test("workspace header titles share semantic ownership", () => {
  const tokens = readFrontend("styles.css");
  const notesNavigator = readFrontend(
    "pages/(task-workspace)/notes/components/navigator.css",
  );
  const taskNavigator = readFrontend(
    "pages/(task-workspace)/tasks/components/navigator.css",
  );
  const taskNavigatorView = readFrontend(
    "pages/(task-workspace)/tasks/components/navigator.ts",
  );
  const detail = readFrontend(
    "pages/(task-workspace)/tasks/(detail)/layout.css",
  );
  const settingsNavigator = readFrontend(
    "pages/(task-workspace)/settings/components/navigator.css",
  );
  const settingsNavigatorView = readFrontend(
    "pages/(task-workspace)/settings/components/navigator.ts",
  );
  const settingsLayout = readFrontend(
    "pages/(task-workspace)/settings/layout.css",
  );
  const appearanceView = readFrontend(
    "pages/(task-workspace)/settings/appearance/page.ts",
  );

  assert.match(tokens, /--workspace-header-title-size: 0\.8125rem/);
  assert.match(tokens, /--workspace-pane-title-color: var\(--control-fg\)/);
  // Each list names its tab in the header title's size, in the shared color.
  for (const [css, selector] of [
    [taskNavigator, ".task-list-title"],
    [notesNavigator, ".notes-navigator-title"],
    [settingsNavigator, ".settings-navigator-title"],
  ]) {
    cssBlockMatching(css, selector, [
      /color: var\(--workspace-pane-title-color\)/,
      /font-size: var\(--workspace-header-title-size\)/,
      /font-weight: 700/,
      /text-overflow: ellipsis/,
      /white-space: nowrap/,
    ]);
  }
  assert.match(taskNavigatorView, /<h2 class="task-list-title">\$\{message\(copy\.tasks\)\}<\/h2>/);
  assert.match(
    settingsNavigatorView,
    /<h2 class="settings-navigator-title">\$\{message\(copy\.settings\)\}<\/h2>/,
  );
  assert.doesNotMatch(
    appearanceView,
    /settings-navigator-title/,
    "Appearance content must not repeat the Settings navigator's title",
  );
  assert.doesNotMatch(taskNavigator, /task-list-primary-(?:brand|icon)/);
  assert.doesNotMatch(settingsNavigator, /settings-navigator-header (?:img|strong)/);
  cssBlockMatching(settingsNavigator, ".settings-navigator-header", [
    /height: var\(--task-workspace-header-size\)/,
    /padding: 0 var\(--interface-space-6\)/,
    /box-shadow: var\(--structural-shadow-block-end\)/,
  ]);
  assert.match(
    detail,
    /--task-detail-header-title-size: var\(--workspace-header-title-size\)/,
  );
  assert.match(
    settingsLayout,
    /--settings-page-title-size: var\(--workspace-header-title-size\)/,
  );
});

test("App Shell foreground recovery notice owns viewport-wide connection chrome", () => {
  const appShell = readFrontend("pages/layout.css");
  const navigator = readFrontend(
    "pages/(task-workspace)/tasks/components/navigator.css",
  );
  const detail = readFrontend(
    "pages/(task-workspace)/tasks/(detail)/(task)/layout.css",
  );

  cssBlockMatching(appShell, ".app-foreground-recovery", [
    /position: fixed/,
    /left: 50%/,
    /width: max-content/,
    /max-width: calc\(100vw - var\(--interface-space-12\)\)/,
    /background: var\(--warning-soft\)/,
    /box-shadow: var\(--structural-shadow-panel\)/,
    /transform: translateX\(-50%\)/,
  ]);
  cssBlockMatching(navigator, ":host", [
    /position: relative/,
    /display: grid/,
    /grid-template-rows:/,
    /minmax\(0, 1fr\)/,
  ]);
  cssBlockMatching(navigator, ".task-list-scroll", [
    /min-height: 0/,
    /overflow: auto/,
  ]);
  cssBlockMatching(navigator, ".task-list-primary-header", [
    /border-bottom: 1px solid var\(--border\)/,
    /box-shadow: var\(--structural-shadow-block-end\)/,
  ]);
  cssBlockMatching(readFrontend("pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane.css"), ".task-conversation-pane", [
    /position: relative/,
    /grid-template-rows: minmax\(0, 1fr\) auto/,
  ]);
  assert.doesNotMatch(navigator, /task-list-availability/);
  assert.doesNotMatch(detail, /task-stream-state/);
});

test("component styles do not own literal colors", () => {
  const literalColor = /#[0-9a-fA-F]{3,8}\b|rgb\(\s*\d/;
  const owners = frontendSources().filter(
    ([path]) => path.endsWith(".css") && path !== "styles.css",
  );

  for (const [path, source] of owners) {
    assert.doesNotMatch(
      source,
      literalColor,
      `${path} must consume semantic color tokens from styles.css`,
    );
  }
});

test("Settings roles share inherited constraints without sharing leaf selectors", () => {
  const settingsLayout = readFrontend(
    "pages/(task-workspace)/settings/layout.css",
  );
  for (const token of [
    "--settings-content-max-width",
    "--settings-content-padding-block",
    "--settings-content-padding-inline",
    "--settings-section-gap",
    "--settings-text-size",
    "--settings-page-title-size",
    "--settings-page-description-size",
    "--settings-field-label-size",
    "--settings-field-description-size",
    "--settings-detail-label-size",
    "--settings-detail-value-size",
    "--settings-page-action-size",
    "--settings-context-action-size",
  ]) {
    assert.match(settingsLayout, new RegExp(`${token}:`));
  }
  assert.match(
    settingsLayout,
    /--settings-text-size: max\(14px, 0\.8125rem\)/,
  );
  assert.match(
    settingsLayout,
    /--settings-detail-value-size: var\(--settings-text-size\)/,
  );

  const pages = [
    [
      "pages/(task-workspace)/settings/appearance/page.css",
      "settings-appearance",
    ],
    ["pages/(task-workspace)/settings/files/page.css", "settings-files"],
    ["pages/(task-workspace)/settings/fonts/page.css", "settings-fonts"],
    [
      "pages/(task-workspace)/settings/language-servers/page.css",
      "settings-language-servers",
    ],
    ["pages/(task-workspace)/settings/codex/page.css", "settings-codex"],
    ["pages/(task-workspace)/settings/about/page.css", "settings-about"],
    ["pages/(task-workspace)/settings/claude/page.css", "settings-claude"],
    ["pages/(task-workspace)/settings/grok/page.css", "settings-grok"],
    ["pages/(task-workspace)/settings/antigravity/page.css", "settings-antigravity"],
    ["pages/(task-workspace)/settings/copilot/page.css", "settings-copilot"],
    ["pages/(task-workspace)/settings/voice/page.css", "settings-voice"],
  ];
  for (const [path, container] of pages) {
    const source = readFrontend(path);
    assert.match(source, new RegExp(`container: ${container} / inline-size`));
    assert.match(source, /var\(--settings-content-max-width\)/);
    assert.match(source, /var\(--settings-content-padding-block\)/);
    assert.match(source, /var\(--settings-content-padding-inline\)/);
    assert.match(source, /var\(--settings-page-description-size\)/);
  }

  const appLayout = readFrontend("pages/layout.ts");
  const taskWorkspace = readFrontend("pages/(task-workspace)/layout.ts");
  const tasksPage = readFrontend("pages/(task-workspace)/tasks/layout.ts");
  const settingsWorkspace = readFrontend(
    "pages/(task-workspace)/settings/layout.ts",
  );
  assert.match(appLayout, /<main class="app-main"/);
  for (const source of [taskWorkspace, tasksPage, settingsWorkspace]) {
    assert.doesNotMatch(source, /<\/?main\b/);
  }
  assert.match(
    settingsWorkspace,
    /role="region"[\s\S]*aria-labelledby="settings-workspace-title"/,
  );
  assert.match(settingsWorkspace, /<h1 id="settings-workspace-title">\$\{/);

  for (const path of [
    "pages/(task-workspace)/settings/appearance/page.ts",
    "pages/(task-workspace)/settings/files/page.ts",
    "pages/(task-workspace)/settings/codex/page.ts",
    "pages/(task-workspace)/settings/about/page.ts",
  ]) {
    assert.doesNotMatch(
      readFrontend(path),
      /<h2 id="settings-(?:appearance|files|codex|about)-title"/,
    );
  }
  assert.match(
    readFrontend("pages/(task-workspace)/settings/components/navigator.ts"),
    /aria-label=\$\{message\(copy\.sections\)\}/,
  );
  assert.doesNotMatch(
    readFrontend("pages/(task-workspace)/settings/components/navigator.ts"),
    /Local to this browser/,
  );

  const appearancePage = readFrontend(
    "pages/(task-workspace)/settings/appearance/page.ts",
  );
  assert.match(appearancePage, /settings-text-preview/);
  assert.doesNotMatch(appearancePage, /TypefacePreset/);
  const fontsPage = readFrontend("pages/(task-workspace)/settings/fonts/page.ts");
  assert.match(fontsPage, /settings-fonts-preview/);
  assert.match(fontsPage, /setting: "uiTypefacePreset"/);
  assert.match(fontsPage, /setting: "codeTypefacePreset"/);
  assert.match(fontsPage, /inlineIcon\(\s*"RotateCcw"/);
  assert.match(appearancePage, /inlineIcon\("RotateCcw"/);
  assert.match(appearancePage, /data-reset-label=/);
  assert.doesNotMatch(appearancePage, /data-typeface-description/);
  assert.doesNotMatch(appearancePage, /settings-interface-preview/);
  assert.doesNotMatch(appearancePage, /data-typeface-availability/);
  assert.doesNotMatch(appearancePage, /\.availability/);
  assert.doesNotMatch(appearancePage, /icons\/favicon-32\.png/);
  assert.doesNotMatch(appearancePage, />Open</);

  cssBlockMatching(
    readFrontend("pages/(task-workspace)/settings/components/detail-list.css"),
    "dd {",
    [/font-size: var\(--settings-detail-value-size\)/],
  );
});

test("interface spacing scales instead of bypassing the appearance axis", () => {
  const declarations = frontendSources()
    .filter(([path]) => path.endsWith(".css"))
    .flatMap(([path, source]) =>
      [...source.matchAll(
        /^\s*(gap|row-gap|column-gap|padding(?:-(?:block|inline)(?:-(?:start|end))?|-(?:top|right|bottom|left))?|margin(?:-(?:block|inline)(?:-(?:start|end))?|-(?:top|right|bottom|left))?)\s*:\s*([^;]+);/gm,
      )].map((match) => ({ path, property: match[1], value: match[2].trim() })),
    );

  const bypasses = declarations.filter(({ value }) => /(?:^|\s|\()\d*\.?\d+px\b/.test(value));
  assert.deepEqual(
    bypasses,
    [],
    "Interface-owned spacing must use rem or semantic Interface tokens",
  );
});

test("common chrome shares one icon slot and control geometry", () => {
  const root = readFrontend("styles.css");
  for (const token of [
    "--interface-control-gap",
    "--interface-toolbar-gap",
    "--interface-toolbar-padding-inline",
    "--interface-control-padding-inline",
    "--interface-icon-size",
    "--interface-icon-small-size",
    "--interface-icon-large-size",
    "--interface-icon-slot-size",
  ]) {
    assert.match(root, new RegExp(`${token}:`));
  }

  const owners = [
    ["pages/(task-workspace)/tasks/component-styles/action-icon.css", ":scope"],
    [
      "pages/(task-workspace)/tasks/(detail)/components/git-menu.css",
      ".task-git-icon",
    ],
    ["components/file-viewer/components/details.css", ".file-details-icon"],
    ["pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.css", ".commit-tree-back-icon"],
    ["pages/(task-workspace)/tasks/(detail)/(github)/layout.css", ".task-domain-back-icon"],
  ];
  for (const [path, selector] of owners) {
    const source = readFrontend(path);
    const block = cssBlock(source, selector);
    assert.match(block, /width: var\(--interface-icon-size\)/, `${path} ${selector}`);
    assert.match(block, /height: var\(--interface-icon-size\)/, `${path} ${selector}`);
  }
});

test("visible inline icons have explicit block geometry from their UI owner", () => {
  const owners = [
    ["pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree.css", ".commit-tree-back-icon", "--interface-icon-size"],
    ["pages/(task-workspace)/tasks/(detail)/(github)/layout.css", ".task-domain-back-icon", "--interface-icon-size"],
    ["pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.css", ".log-fetch-icon", "--interface-icon-size"],
    ["pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page.css", ".log-review-icon", "--interface-icon-small-size"],
    ["pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.css", ".github-pull-files-icon", "--interface-icon-small-size"],
    ["pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/list/page.css", ".github-pull-icon", "--interface-icon-small-size"],
    ["pages/(task-workspace)/settings/layout.css", ".settings-workspace-back-icon", "--interface-icon-size"],
    ["pages/(task-workspace)/settings/appearance/page.css", ".settings-reset-all-icon", "--interface-icon-size"],
    ["pages/(task-workspace)/settings/appearance/page.css", ".settings-reset-icon", "--interface-icon-size"],
    ["pages/(task-workspace)/layout.css", ".task-workspace-route-control-icon", "--interface-icon-size"],
    ["pages/(task-workspace)/components/navigation.css", ".task-workspace-navigation-icon", "--interface-icon-size"],
    ["pages/(task-workspace)/tasks/component-styles/action-icon.css", ":scope", "--interface-icon-size"],
    ["pages/(task-workspace)/tasks/components/composer.css", ".task-primary-action-icon", "--interface-icon-size"],
    ["pages/(task-workspace)/tasks/components/active-task-list/components/section.css", ".task-repository-icon", "--task-list-icon-size"],
    ["pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.css", ".task-row-worktree-icon", "--task-list-icon-size"],
    ["pages/(task-workspace)/tasks/components/archived-task-list.css", ".task-repository-icon", "--task-list-icon-size"],
    ["pages/(task-workspace)/tasks/components/archived-task-list.css", ".task-row-worktree-icon", "--task-list-icon-size"],
    ["pages/(task-workspace)/tasks/components/archived-task-list.css", ".task-archived-action-icon", "--interface-icon-size"],
    ["components/file-navigator/components/list.css", ".file-refresh-icon", "--interface-icon-size"],
    ["components/file-tree.css", ".entry-icon-svg", "--file-tree-icon-size"],
    ["components/file-viewer/components/details.css", ".file-details-icon", "--interface-icon-size"],
    ["components/pagination/components/button.css", ".pagination-icon", "--interface-icon-small-size"],
  ];

  for (const [path, selector, token] of owners) {
    const block = cssBlockContaining(readFrontend(path), selector, "width:");
    assert.match(block, /display: block/, `${path} ${selector}`);
    assert.match(block, new RegExp(`width: var\\(${token}\\)`), `${path} ${selector}`);
    assert.match(block, new RegExp(`height: var\\(${token}\\)`), `${path} ${selector}`);
  }
});

test("icon-only controls do not fall back to baseline-dependent text glyphs", () => {
  const sources = frontendSources();
  const forbidden = ["&times;", "&uarr;", "&#8964;"];

  for (const [path, source] of sources) {
    for (const glyph of forbidden) {
      assert.equal(
        source.includes(glyph),
        false,
        `${path} must render ${glyph} through the shared icon system`,
      );
    }
  }
});

test("the browser fixture renders every shared inline icon used by production", () => {
  const usedNames = new Set(
    frontendSources().flatMap(([, source]) =>
      [...source.matchAll(/\binlineIcon\("([A-Za-z0-9]+)"/g)].map(
        (match) => match[1],
      ),
    ),
  );
  const fixture = readFileSync(
    resolve(e2eSupportRoot, "browser-defaults.js"),
    "utf8",
  );
  const fixtureNames = new Set(
    [...fixture.matchAll(/export const ([A-Za-z0-9]+)\s*=/g)].map(
      (match) => match[1],
    ),
  );

  assert.deepEqual(
    [...usedNames].filter((name) => !fixtureNames.has(name)).sort(),
    [],
    "Playwright must not silently replace production icons with screen-reader-only placeholders",
  );
});

test("icon-only controls use square slots from their semantic control tier", () => {
  const pageControls = [
    [
      "pages/(task-workspace)/settings/layout.css",
      '.settings-workspace-detail-header button',
      "--interface-control-hit-size",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/command-dialog.css",
      ".task-command-dialog-close",
      "--interface-control-hit-size",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/tool-call-dialog.css",
      ".task-tool-call-dialog-close",
      "--interface-control-hit-size",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/markdown-preview-dialog.css",
      ".task-markdown-preview-close",
      "--interface-control-hit-size",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/mermaid-preview-dialog.css",
      ".task-mermaid-preview-close",
      "--interface-control-hit-size",
    ],
    [
      "pages/(task-workspace)/tasks/components/image-preview-dialog.css",
      ".task-image-preview-close",
      "--interface-control-hit-size",
    ],
    [
      "pages/(task-workspace)/tasks/components/task-switcher-dialog.css",
      ".task-switcher-close",
      "--interface-control-hit-size",
    ],
    [
      "pages/(task-workspace)/tasks/components/composer.css",
      ".task-primary-action-button",
      "--interface-control-hit-size",
    ],
  ];
  const contextualControls = [
    [
      "pages/(task-workspace)/tasks/components/composer/components/attachments.css",
      ".task-composer-attachment-remove",
      "--interface-compact-hit-size",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/assistant-message/components/copy-button.css",
      ".task-assistant-message-copy",
      "--interface-compact-hit-size",
    ],
  ];

  for (const [path, selector, token] of [...pageControls, ...contextualControls]) {
    cssBlockMatching(readFrontend(path), selector, [
      new RegExp(`width: var\\(${token}\\)`),
      new RegExp(`height: var\\(${token}\\)`),
      /place-items: center/,
    ]);
  }

  const settingsLayout = readFrontend("pages/(task-workspace)/settings/layout.css");
  cssBlockMatching(settingsLayout, ".settings-workspace-detail-header", [
    /column-gap: var\(--interface-space-3\)/,
  ]);
  cssBlockMatching(
    settingsLayout,
    ".settings-workspace-detail-header button::before",
    [
      /inset: var\(--interface-control-hit-outset\)/,
      /border: 1px solid var\(--border\)/,
      /border-radius: 0\.25rem/,
      /background: var\(--surface\)/,
    ],
  );
  cssBlockMatching(
    settingsLayout,
    ".settings-workspace-detail-header button:hover::before",
    [
      /border-color: var\(--border-strong\)/,
      /background: var\(--control-hover-bg\)/,
    ],
  );
});

test("compact icon controls declare shared styles at their own component boundary", () => {
  // Each component names the target in its own root.
  for (const [path, target] of [
    ["pages/(task-workspace)/layout", ".task-workspace-route-controls > .task-workspace-route-control"],
    ["components/pagination/components/button", ".pagination-button"],
    ["components/file-navigator/components/list", ".file-refresh-button"],
    ["components/file-viewer", ".viewer-close-button"],
    ["components/file-viewer/components/details", ".file-details-button"],
    ["pages/(task-workspace)/notes/components/info", ".notes-info-button"],
    ["pages/(task-workspace)/notes/components/document", ".note-document-split"],
    ["pages/(task-workspace)/notes/components/document", ".note-document-close"],
    ["pages/(task-workspace)/notes/components/navigator", ".notes-picker-back"],
    ["pages/(task-workspace)/notes/components/navigator", ".notes-picker-close"],
    ["pages/(task-workspace)/tasks/components/navigator", ".task-list-header-action"],
    ["pages/(task-workspace)/tasks/(detail)/(git)/(log)/commit/components/changes-tree", ".commit-tree-back"],
    ["pages/(task-workspace)/tasks/(detail)/(github)/layout", ".task-domain-back"],
    ["pages/(task-workspace)/tasks/(detail)/(git)/(log)/list/page", ".log-fetch-button"],
    ["pages/(task-workspace)/tasks/(detail)/components/terminal-button", ".task-terminal-button"],
    ["pages/(task-workspace)/tasks/(detail)/components/git-menu", ".task-git-button"],
    ["pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info", ".task-detail-info-button"],
    ["pages/(task-workspace)/tasks/(detail)/terminal/page", ".terminal-page-bar > .terminal-page-button"],
  ]) {
    assert.ok(
      sharedStyleApplications(readFrontendModule(path), "compact-icon-button.css").includes(target),
      path,
    );
  }
  const compact = readFrontend("component-styles/compact-icon-button.css");
  assert.match(compact, /width: var\(--interface-compact-hit-size\)/);
  assert.match(compact, /height: var\(--interface-compact-hit-size\)/);
  assert.match(compact, /margin-block: calc\(0rem - var\(--interface-compact-hit-outset\)\)/);
  assert.match(compact, /place-items: center/);
});

test("archived actions use a visually secondary compact base", () => {
  const archivedList = readFrontend("pages/(task-workspace)/tasks/components/archived-task-list.css");

  // Restore and Delete take the square New Task takes at a Section header's
  // end, and its press.
  cssBlockMatching(archivedList, ".task-archived-actions", [
    /grid-auto-columns: max\(var\(--interface-icon-slot-size\), 3ch\)/,
  ]);
  cssBlockMatching(archivedList, ".task-archived-action-button", [
    /justify-self: stretch/,
    /aspect-ratio: 1/,
    /color: var\(--border-strong\)/,
  ]);
  cssBlockMatching(archivedList, ".task-archived-action-button::after", [
    /inset-block: calc\(\(100% - var\(--task-list-row-height\)\) \/ 2\)/,
    /inset-inline: calc\(\(100% - var\(--interface-compact-hit-size\)\) \/ 2\)/,
  ]);
  cssBlockMatching(archivedList, ".task-archived-action-button::before", [
    /inset: 0/,
    /border: 1px solid transparent/,
    /background: transparent/,
  ]);
  cssBlockMatching(archivedList, ".task-archived-action-button:not\(:disabled\):hover::before", [
    /border-color: var\(--border\)/,
    /background: var\(--control-subtle-hover-bg\)/,
  ]);
  cssBlockMatching(archivedList, ".task-delete-button", [
    /color: var\(--danger\)/,
  ]);
  cssBlockMatching(archivedList, ".task-delete-button .task-archived-action-icon", [
    /opacity: 0\.62/,
  ]);
  cssBlockMatching(archivedList, ".task-delete-button:not\(:disabled\):hover", [
    /color: var\(--danger-strong\)/,
  ]);
  cssBlockMatching(archivedList, ".task-delete-button:not\(:disabled\):hover::before", [
    /border-color: var\(--danger-border\)/,
    /background: var\(--danger-faint\)/,
  ]);
});

test("Task Info actions visibly distinguish their disabled state", () => {
  const actions = readFrontend(
    "pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.css",
  );

  // A row that cannot be used now dims its words and keeps the plain cursor.
  cssBlockMatching(actions, ".task-detail-action:disabled {", [
    /cursor: default/,
  ]);
  cssBlockMatching(actions, ".task-detail-action:disabled > * {", [
    /color: var\(--disabled-text\)/,
  ]);
  cssBlockMatching(
    actions,
    ".task-detail-follow-up:not\(:disabled\):hover::before",
    [/border-color: var\(--border-strong\)/],
  );
  cssBlockMatching(
    actions,
    ".task-detail-follow-up:disabled {",
    [
      /color: var\(--disabled-text\)/,
      /cursor: not-allowed/,
      /opacity: 0\.58/,
    ],
  );
  cssBlockMatching(
    actions,
    ".task-detail-follow-up:disabled::before",
    [
      /border-color: var\(--border\)/,
      /background: var\(--surface-muted\)/,
    ],
  );
});

test("visible controls separate responsive geometry from coarse-pointer hit area", () => {
  const tokens = readFrontend("styles.css");
  for (const token of [
    "--interface-control-visual-size",
    "--interface-control-hit-size",
    "--interface-control-hit-outset",
    "--interface-compact-visual-size",
    "--interface-compact-hit-size",
    "--interface-compact-hit-outset",
  ]) {
    assert.match(tokens, new RegExp(`${token}:`));
  }

  const controls = [
    [
      "pages/(task-workspace)/settings/layout.css",
      ".settings-workspace-detail-header button::before",
      "--interface-control-hit-outset",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/command-dialog.css",
      ".task-command-dialog-close::before",
      "--interface-control-hit-outset",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/tool-call-dialog.css",
      ".task-tool-call-dialog-close::before",
      "--interface-control-hit-outset",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/markdown-preview-dialog.css",
      ".task-markdown-preview-close::before",
      "--interface-control-hit-outset",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/mermaid-preview-dialog.css",
      ".task-mermaid-preview-close::before",
      "--interface-control-hit-outset",
    ],
    [
      "pages/(task-workspace)/tasks/components/image-preview-dialog.css",
      ".task-image-preview-close::before",
      "--interface-control-hit-outset",
    ],
    [
      "pages/(task-workspace)/tasks/components/task-switcher-dialog.css",
      ".task-switcher-close::before",
      "--interface-control-hit-outset",
    ],
    ["pages/(task-workspace)/tasks/components/composer.css", ".task-primary-action-button::before", "--interface-control-hit-outset"],
    ["pages/(task-workspace)/tasks/components/composer/components/attachments.css", ".task-composer-attachment-remove::before", "--interface-compact-hit-outset"],
    ["pages/(task-workspace)/tasks/components/task-turn-options/component-styles/picker-button.css", ":scope::before", "--interface-compact-hit-outset"],
    ["pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/assistant-message/components/suggested-prompts.css", ".task-suggested-prompt::before", "--interface-compact-hit-outset"],
    ["pages/(task-workspace)/settings/appearance/page.css", ".settings-reset-all::before", "--interface-control-hit-outset"],
    ["pages/(task-workspace)/settings/appearance/page.css", ".settings-inline-reset::before", "--interface-compact-hit-outset"],
    ["pages/(task-workspace)/settings/components/refresh-button.css", "button::before {", "--interface-control-hit-outset"],
    ["pages/(task-workspace)/settings/codex/page.css", ".settings-runtime-control button::before", "--interface-control-hit-outset"],
    ["pages/(task-workspace)/settings/codex/page.css", ".settings-codex-updates button::before", "--interface-control-hit-outset"],
    ["pages/(task-workspace)/settings/about/page.css", ".settings-about-actions button::before", "--interface-control-hit-outset"],
    ["pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.css", ".task-detail-follow-up::before", "--interface-compact-hit-outset"],
  ];

  for (const [path, selector, token] of controls) {
    const block = cssBlockContaining(readFrontend(path), selector, "inset:");
    assert.match(block, new RegExp(token), `${path} ${selector}`);
  }

});

test("contextual and inline actions stay compact while page and primary actions stay regular", () => {
  const compactControls = [
    [
      "components/segmented-control.css",
      ":host {",
      "--interface-compact-visual-size",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/approval.css",
      ".task-approval-actions .task-secondary-button",
      "--interface-compact-visual-size",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/assistant-message/components/suggested-prompts.css",
      "\n.task-suggested-prompt {",
      "--interface-compact-visual-size",
    ],
    [
      "pages/(task-workspace)/tasks/components/archived-task-list.css",
      '[data-task-action="load-more-archived-tasks"]',
      "--interface-compact-visual-size",
    ],
    [
      "pages/(task-workspace)/settings/appearance/page.css",
      ".settings-inline-reset",
      "--settings-context-action-size",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.css",
      ".github-pull-files-button",
      "--interface-compact-visual-size",
    ],
  ];

  for (const [path, selector, token] of compactControls) {
    const block = cssBlockContaining(readFrontend(path), selector, token);
    assert.match(
      block,
      new RegExp(`(?:min-)?height: var\\(${token}\\)`),
      `${path} ${selector}`,
    );
  }

  const pageActions = [
    [
      "pages/(task-workspace)/settings/appearance/page.css",
      ".settings-reset-all",
    ],
    [
      "pages/(task-workspace)/settings/components/refresh-button.css",
      "button {",
    ],
    [
      "pages/(task-workspace)/settings/codex/page.css",
      ".settings-runtime-control button",
    ],
    [
      "pages/(task-workspace)/settings/codex/page.css",
      ".settings-codex-updates button",
    ],
    [
      "pages/(task-workspace)/settings/about/page.css",
      ".settings-about-actions button",
    ],
  ];
  for (const [path, selector] of pageActions) {
    const block = cssBlockContaining(
      readFrontend(path),
      selector,
      "--settings-page-action-size",
    );
    assert.match(
      block,
      /min-height: var\(--settings-page-action-size\)/,
      `${path} ${selector}`,
    );
  }
});

test("dense contextual toolbars separate visual size from coarse-pointer hit area", () => {
  const tokens = readFrontend("styles.css");
  const segmentedControl = readFrontend("components/segmented-control.css");
  const reviewLayout = readFrontend(
    "pages/(task-workspace)/tasks/(detail)/(review)/layout.css",
  );

  assert.match(tokens, /--interface-compact-visual-size: 1\.875rem;/);
  assert.match(
    tokens,
    /--interface-compact-hit-size:[\s\S]*--interface-compact-visual-size[\s\S]*--interface-target-floor/,
  );
  assert.match(
    tokens,
    /--interface-compact-hit-outset:[\s\S]*--interface-target-floor[\s\S]*--interface-compact-visual-size/,
  );
  assert.match(
    segmentedControl,
    /\nbutton \{[\s\S]*height: var\(--interface-compact-hit-size\)[\s\S]*margin-block: calc\(0rem - var\(--interface-compact-hit-outset\)\)/,
  );
  assert.match(
    segmentedControl,
    /font-size: var\(--interface-meta-font-size\);/,
  );
  assert.match(
    segmentedControl,
    /\nbutton \{[\s\S]*min-width: var\(--interface-compact-hit-size\);/,
  );
  // Labelled, Review's and the file viewer's choices are as wide as their
  // names with the shared label padding; only the icons-alone look narrows it.
  assert.match(
    segmentedControl,
    /var\(--segmented-control-label-padding-inline, var\(--interface-space-4\)\)/,
  );
  const fileViewer = readFrontend("components/file-viewer.css");
  for (const [owner, css, container] of [
    ["Review", reviewLayout, "review-navigator"],
    ["file viewer", fileViewer, "task-workspace"],
  ]) {
    assert.doesNotMatch(
      css,
      /--segmented-control-column-size|inline-size: [\d.]+rem;/,
      owner,
    );
    assert.doesNotMatch(css, /\{\s*--segmented-control-label-padding-inline/, owner);
    assert.match(
      css,
      new RegExp(
        `@container ${container} \\(width < [\\d.]+rem\\) \\{[^@]*--segmented-control-label-display: none;\\s*--segmented-control-label-padding-inline: var\\(--interface-space-1\\);`,
      ),
      owner,
    );
  }
  assert.match(
    readFrontend("component-styles/compact-icon-button.css"),
    /:scope::before \{[\s\S]*--interface-compact-hit-outset/,
  );
});

test("task rows use full-width selection and compact repository grouping", () => {
  const activeRow = readFrontend(
    "pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.css",
  );
  const activeList = readFrontend(
    "pages/(task-workspace)/tasks/components/active-task-list.css",
  );
  const sectionOwner = readFrontend(
    "pages/(task-workspace)/tasks/components/active-task-list/components/section.css",
  );
  const archivedList = readFrontend(
    "pages/(task-workspace)/tasks/components/archived-task-list.css",
  );
  const row = cssBlock(activeRow, "\n.task-row {");
  const focus = cssBlock(activeRow, "\n.task-row:focus-visible,");
  const hover = cssBlock(activeRow, /\n\s*\.task-row:hover \{/);
  const selected = cssBlock(
    activeRow,
    '\n.task-row[aria-current="true"]',
  );
  const section = cssBlock(
    sectionOwner,
    ":host {",
  );
  // The open Section shows on its New Task button; the header only folds.
  const selectedSection = cssBlock(
    sectionOwner,
    '\n.section-open[aria-current="page"] {',
  );

  assert.doesNotMatch(row, /border-left/);
  assert.doesNotMatch(focus, /border-left/);
  assert.doesNotMatch(hover, /border-left/);
  assert.doesNotMatch(selected, /border-left/);
  assert.doesNotMatch(section, /border-left/);
  assert.doesNotMatch(selectedSection, /border-left/);
  assert.match(selectedSection, /background: var\(--control-active-bg\)/);
  assert.doesNotMatch(sectionOwner, /task-repository-select\[aria-current/);
  assert.match(row, /width: calc\(100% \+ var\(--task-repository-indent\)\)/);
  assert.match(
    row,
    /margin-inline-start: calc\(0rem - var\(--task-repository-indent\)\)/,
  );
  assert.match(
    row,
    /padding-inline-start: var\(--interface-space-8\)/,
  );
  assert.match(cssBlock(readFrontend("styles.css"), ":root {"), /--task-list-indicators-width: 3rem/);
  assert.match(row, /grid-template-columns: minmax\(0, 1fr\) var\(--task-list-indicators-width\)/);
  assert.match(row, /gap: 0\.25rem/);
  assert.match(selected, /background: var\(--selection-bg\)/);
  assert.doesNotMatch(selected, /color-mix/);

  for (const rowOwner of [activeRow, archivedList]) {
    const title = cssBlock(rowOwner, "\n.task-row-title");
    const indicators = cssBlock(rowOwner, "\n.task-row-indicators");
    assert.match(title, /font-weight: 500/);
    assert.match(indicators, /width: var\(--task-list-indicators-width\)/);
    assert.match(indicators, /min-width: 0/);
    assert.match(cssBlock(rowOwner, "\n.task-row-time"), /white-space: nowrap/);
  }
  assert.match(
    cssBlock(activeList, "\n.task-repository-group + .task-repository-group {"),
    /margin-top: var\(--interface-space-8\)/,
  );
  assert.match(
    cssBlock(sectionOwner, "\n.task-repository-header {"),
    /min-height: var\(--task-list-row-height\)/,
  );
  assert.match(
    cssBlock(sectionOwner, "\nbutton.task-repository-select {"),
    /position: absolute[\s\S]*inset: 0/,
  );
  assert.match(
    cssBlock(archivedList, "\n.task-repository-group + .task-repository-group {"),
    /margin-top: var\(--interface-space-8\)/,
  );
  assert.match(
    cssBlock(archivedList, "\n.task-repository-header {"),
    /min-height: var\(--task-list-row-height\)/,
  );
});

test("text actions use the shared Interface metadata scale instead of root body text", () => {
  const owners = [
    ["component-styles/secondary-button.css", ":scope"],
    [
      "pages/(task-workspace)/tasks/components/navigator.css",
      ".task-list-actions-popover > button",
    ],
    [
      "pages/(task-workspace)/tasks/(detail)/components/git-menu.css",
      ".task-git-popover > button",
    ],
    ["pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info.css", ".task-detail-meta {"],
    ["pages/(task-workspace)/tasks/(detail)/(task)/components/summary/components/info/components/actions.css", ".task-detail-action {"],
    ["pages/(task-workspace)/tasks/(detail)/(github)/(pulls)/detail/page.css", ".github-pull-commit a"],
  ];

  for (const [path, selector] of owners) {
    const block = cssBlockContaining(readFrontend(path), selector, "font-size:");
    assert.match(
      block,
      /font-size: var\(--interface-meta-font-size\)/,
      `${path} ${selector}`,
    );
  }
});

test("mixed surfaces keep content and controls on separate axes", () => {
  const composer = readFrontend(
    "pages/(task-workspace)/tasks/components/composer.css",
  );
  const owner = "pages/(task-workspace)/tasks/components/task-turn-options";
  const model = readFrontend(`${owner}/components/model-picker.css`);
  const permission = readFrontend(`${owner}/components/permission-picker.css`);
  const pickerButton = readFrontend(`${owner}/component-styles/picker-button.css`);
  const pickerOption = readFrontend(`${owner}/component-styles/picker-option.css`);
  const pickerPopover = readFrontend(`${owner}/component-styles/picker-popover.css`);
  const modelComponent = readFrontend(`${owner}/components/model-picker.ts`);
  assert.ok(modelComponent.includes('scopedStyle(pickerButton, ".task-model-button")'));
  assert.ok(modelComponent.includes('scopedStyle(pickerOption, ".task-model-option")'));
  assert.ok(modelComponent.includes('scopedStyle(pickerPopover, ".task-model-popover")'));
  const permissionComponent = readFrontend(`${owner}/components/permission-picker.ts`);
  assert.ok(permissionComponent.includes('scopedStyle(pickerButton, ".task-permission-button")'));
  assert.ok(permissionComponent.includes('scopedStyle(pickerOption, ".task-permission-option")'));
  assert.ok(permissionComponent.includes('scopedStyle(pickerPopover, ".task-permission-popover")'));
  assert.match(
    composer,
    /\.task-composer textarea[\s\S]*font-size: var\(--conversation-font-size\)/,
  );
  assert.match(
    pickerButton,
    /:scope[\s\S]*min-height: var\(--interface-compact-visual-size\)/,
  );
  assert.match(
    model,
    /\.task-model-button \{[\s\S]*grid-template-columns: minmax\(0, 1fr\) auto;/,
  );
  assert.match(
    model,
    /\.task-model-button\.has-speed \{[\s\S]*grid-template-columns: minmax\(0, 1fr\) auto auto;/,
  );
  assert.doesNotMatch(model + permission, /\.task-(?:model-(?:icon|caret)|permission-caret)/);
  // The permission shield never sits beside its label: it stands in for the
  // label where the row has little room and is hidden everywhere else.
  assert.match(permission, /\.task-permission-icon \{\s*display: none;/);
  assert.match(
    permission,
    /@container turn-options \(max-width: [^)]+\) \{[\s\S]*\.task-permission-icon \{\s*display: block;\s*\}\s*\.task-permission-label \{\s*display: none;/,
  );
  assert.match(
    pickerPopover,
    /:scope \{[\s\S]*padding: 0\.5rem;/,
  );
  assert.match(
    pickerOption,
    /:scope \{[\s\S]*gap: 0\.5rem;[\s\S]*padding: 0\.375rem;/,
  );
  assert.match(
    pickerOption,
    /:scope \{[\s\S]*min-height: max\(2\.125rem, calc\(var\(--interface-target-floor\) - 2px\)\)/,
  );
  assert.match(
    model,
    /\.task-model-option strong \{[\s\S]*font-weight: 600;/,
  );
  assert.match(
    model,
    /\.task-model-speed-icon \{[\s\S]*width: 0\.75rem;[\s\S]*height: 0\.75rem;[\s\S]*fill: currentColor;[\s\S]*stroke-width: 2;/,
  );

  const approval = readFrontend(
    "pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/approval.css",
  );
  assert.match(
    approval,
    /\.task-approval-card p[\s\S]*font-size: var\(--conversation-font-size\)/,
  );
  assert.match(
    approval,
    /\.task-approval-card pre[\s\S]*font-size: var\(--code-font-size\)/,
  );
  const olderHistory = readFrontend("pages/(task-workspace)/tasks/(detail)/(task)/components/conversation-pane/components/conversation/components/older-history.css");
  assert.match(
    olderHistory,
    /\.task-load-older button \{[^}]*min-height: var\(--interface-compact-visual-size\)/,
  );
});

function tokenConsumers(sources, pattern) {
  return sources
    .filter(([, source]) => pattern.test(source))
    .map(([path]) => path)
    .sort();
}

// The target of each application of the shared style `stylesheet` in a module.
function sharedStyleApplications(source, stylesheet) {
  const name = source.match(
    new RegExp(`^import (\\w+) from "[^"]*/component-styles/${stylesheet.replace(".", "\\.")}\\.js";$`, "m"),
  )?.[1];
  if (!name) return [];
  return [...source.matchAll(
    new RegExp(`\\bscopedStyle\\(\\s*${name},\\s*"([^"]+)",?\\s*\\)`, "g"),
  )].map(([, target]) => target);
}

function frontendSources() {
  return walk(frontendRoot).map((absolutePath) => [
    relative(frontendRoot, absolutePath),
    readFileSync(absolutePath, "utf8"),
  ]);
}

function readFrontend(path) {
  return readFileSync(resolve(frontendRoot, path), "utf8");
}

// A module still in JavaScript or already moved to TypeScript, by its stem.
function readFrontendModule(stem) {
  return existsSync(resolve(frontendRoot, `${stem}.ts`))
    ? readFrontend(`${stem}.ts`)
    : readFrontend(`${stem}.js`);
}

function cssBlock(source, selector) {
  const start = typeof selector === "string" ? source.indexOf(selector) : source.search(selector);
  assert.notEqual(start, -1, `missing selector ${selector}`);
  const open = source.indexOf("{", start);
  const close = source.indexOf("}", open);
  return source.slice(start, close + 1);
}

function cssBlockContaining(source, selector, requiredText) {
  let offset = 0;
  while (offset < source.length) {
    const start = source.indexOf(selector, offset);
    assert.notEqual(start, -1, `missing selector ${selector}`);
    const open = source.indexOf("{", start);
    const close = source.indexOf("}", open);
    const block = source.slice(start, close + 1);
    if (block.includes(requiredText)) {
      return block;
    }
    offset = close + 1;
  }
  assert.fail(`missing ${requiredText} in selector ${selector}`);
}

function cssBlockMatching(source, selector, patterns) {
  let offset = 0;
  while (offset < source.length) {
    const start = source.indexOf(selector, offset);
    assert.notEqual(start, -1, `missing selector ${selector}`);
    const open = source.indexOf("{", start);
    const close = source.indexOf("}", open);
    const block = source.slice(start, close + 1);
    if (patterns.every((pattern) => pattern.test(block))) {
      return block;
    }
    offset = close + 1;
  }
  assert.fail(`missing expected declarations in selector ${selector}`);
}

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "tests") {
      return [];
    }
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      return walk(path);
    }
    return /\.(?:css|js|ts)$/.test(entry.name) &&
      !/\.(?:test|d)\.(?:js|ts)$/.test(entry.name)
      ? [path]
      : [];
  });
}
