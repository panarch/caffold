import { expect, test } from "@playwright/test";
import {
  actionHintDialog,
  activateActionHint,
  workspaceTargets,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import {
  canonicalTaskState,
  captureReviewScreenshot,
} from "../support/task-fixtures.js";

const FIRST_CODE = [
  "fn main() {",
  '    println!("<tag> & value");',
  "",
  '    const long_value = "' + "segment".repeat(24) + '";',
  "}",
  "",
].join("\n");

const SECOND_CODE = [
  "  alpha",
  "",
  "    beta > gamma & delta",
  "",
].join("\n");

const MARKDOWN_SOURCE = [
  "## Release notes",
  "",
  "- Preview renders this list",
  "",
].join("\n");

// The id is too large for a JavaScript number, so a parse and stringify would
// change its last digits.
const COMPACT_JSON =
  '{"id":12345678901234567890,"title":"<Release notes>","tags":["code","json"],"draft":false,"links":{}}';

const FORMATTED_JSON = [
  "{",
  '  "id": 12345678901234567890,',
  '  "title": "<Release notes>",',
  '  "tags": [',
  '    "code",',
  '    "json"',
  "  ],",
  '  "draft": false,',
  '  "links": {}',
  "}",
].join("\n");

const RAW_LABEL = "custom-fence-label-without-highlighting";

test.beforeEach(async ({ context, page }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await installBrowserDefaults(page);
});

test("keeps the code-block toolbar dense and usable across Task viewports", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const scenario = await seedCodeBlockTask(
    page,
    "thread_code_layout_" + testInfo.project.name,
    { markdownBlock: true, jsonBlock: true },
  );
  const tasksPage = page.locator("caffold-tasks-page");
  const userMessage = tasksPage.locator('.task-message[data-message-role="user"]');
  const finalMarkdown = tasksPage.locator(
    'caffold-task-assistant-message[data-message-phase="final"] caffold-task-markdown',
  );
  const blocks = finalMarkdown.locator("caffold-task-code-block");

  await expect(finalMarkdown).toHaveAttribute("code-block-controls", "");
  await expect(userMessage.locator("caffold-task-code-block")).toHaveCount(0);
  await expect(userMessage.locator(".task-user-message-text")).toContainText("```sh");
  await expect(blocks).toHaveCount(4);
  await expect(finalMarkdown.locator(".code-block-label")).toHaveText([
    "rust",
    "Plain text",
    "markdown",
    "json",
  ]);
  await expect(finalMarkdown.getByRole("button", { name: "Wrap code lines" })).toHaveCount(4);
  await expect(finalMarkdown.getByRole("button", { name: "Copy code" })).toHaveCount(4);
  await expect(finalMarkdown.getByRole("button", { name: "Stop formatting JSON" })).toHaveCount(1);
  const previewButton = finalMarkdown.getByRole("button", { name: "Preview Markdown" });
  await expect(previewButton).toHaveCount(1);
  await expect.poll(async () =>
    (await workspaceTargets(page, "task:")).map(([, label]) => label),
  ).toContain("Preview Markdown");
  await expect(blocks.nth(2).getByRole("button", { name: "Preview Markdown" })).toHaveCount(1);
  await expect(previewButton).not.toHaveAttribute("aria-pressed", /.*/);
  await expect(finalMarkdown.locator(".code-block-action-icon-svg")).toHaveCount(10);
  await expect(finalMarkdown.locator("code").filter({ hasText: "inline-only" })).toHaveCount(1);
  await expect(finalMarkdown.getByRole("button", { name: "Injected control" })).toHaveCount(0);
  await expect(
    finalMarkdown.getByRole("button", { name: "Injected component control" }),
  ).toHaveCount(0);
  expect(
    await finalMarkdown.evaluate((markdown) => {
      const codeBlock = markdown.shadowRoot?.querySelector("caffold-task-code-block");
      return {
        codeBlockHasShadowRoot: Boolean(codeBlock?.shadowRoot),
        inlineStyles: [markdown, markdown.shadowRoot, codeBlock?.shadowRoot]
          .filter(Boolean)
          .reduce((count, root) => count + root.querySelectorAll("style").length, 0),
        markdownHasShadowRoot: Boolean(markdown.shadowRoot),
      };
    }),
  ).toEqual({
    codeBlockHasShadowRoot: true,
    inlineStyles: 0,
    markdownHasShadowRoot: true,
  });

  const expectedTarget = testInfo.project.name === "desktop" ? 30 : 40;
  const plainToolbar = await toolbarGeometry(blocks.first());
  const markdownToolbar = await toolbarGeometry(blocks.nth(2));
  const jsonToolbar = await toolbarGeometry(blocks.nth(3));
  expect(plainToolbar.actions).toEqual(["wrap", "copy"]);
  expect(markdownToolbar.actions).toEqual(["preview", "wrap", "copy"]);
  expect(jsonToolbar.actions).toEqual(["format", "wrap", "copy"]);
  for (const toolbar of [plainToolbar, markdownToolbar, jsonToolbar]) {
    expect(toolbar.buttonSizes).toEqual(
      toolbar.actions.map(() => ({ height: expectedTarget, width: expectedTarget })),
    );
    expect(toolbar.contained).toBe(true);
    expect(Math.min(...toolbar.gaps)).toBeGreaterThanOrEqual(6);
    expect(toolbar.labelDoesNotOverlap).toBe(true);
    expect(toolbar.scrollContained).toBe(true);
  }
  // Preview and Format JSON join at the start of the group, so Wrap and Copy
  // keep the same places on every block.
  expect(markdownToolbar.endOffsets.slice(1)).toEqual(plainToolbar.endOffsets);
  expect(jsonToolbar.endOffsets.slice(1)).toEqual(plainToolbar.endOffsets);

  await page.evaluate(async () => {
    const { setAppearanceRangeSetting } = await import("/assets/settings.js");
    setAppearanceRangeSetting("interfaceScalePercent", 120);
    setAppearanceRangeSetting("codeTextPx", 20);
  });
  for (const block of [blocks.first(), blocks.nth(2), blocks.nth(3)]) {
    const expandedToolbar = await toolbarGeometry(block);
    expect(expandedToolbar.contained).toBe(true);
    expect(expandedToolbar.labelDoesNotOverlap).toBe(true);
    expect(expandedToolbar.minimumTarget).toBeGreaterThanOrEqual(expectedTarget);
    expect(expandedToolbar.scrollContained).toBe(true);
  }

  const firstBlock = blocks.first();
  const firstPre = firstBlock.locator("pre");
  await firstPre.evaluate((pre) => {
    pre.scrollLeft = 80;
  });
  const savedScrollLeft = await firstPre.evaluate((pre) => pre.scrollLeft);
  expect(savedScrollLeft).toBeGreaterThan(0);

  await firstBlock.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  await activateFirstActionHint(page, /Wrap code lines$/);
  await expect(firstBlock).toHaveAttribute("data-code-wrap", "on");
  await expect(firstBlock.getByRole("button", { name: "Stop wrapping code lines" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.poll(() =>
    firstPre.evaluate((pre) => pre.scrollWidth <= pre.clientWidth)
  ).toBe(true);

  await firstBlock.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  await activateActionHint(page, /Stop wrapping code lines$/);
  await expect(firstBlock).toHaveAttribute("data-code-wrap", "off");
  await expect.poll(() => firstPre.evaluate((pre) => pre.scrollLeft)).toBe(savedScrollLeft);

  const scroller = tasksPage.locator(".task-conversation-scroll");
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  // The conversation keeps the place it last recorded, so it must have seen
  // the reader reach the end before a block changes height.
  await expect(scroller).not.toHaveAttribute("data-reading-history", /.*/);
  const lastBlock = blocks.last();
  // Showing the JSON as written shortens the block, and the conversation
  // stays at its end as it does for Wrap. The formatted block is taller than
  // a short viewport, so the page presses its button where it is instead of
  // Playwright scrolling it into view first.
  await lastBlock
    .getByRole("button", { name: "Stop formatting JSON" })
    .evaluate((button) => button.click());
  await expect(lastBlock.getByRole("button", { name: "Format JSON" }))
    .toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(() =>
      scroller.evaluate(
        (element) => Math.abs(element.scrollTop),
      )
    )
    .toBeLessThanOrEqual(2);
  await lastBlock.getByRole("button", { name: "Wrap code lines" }).click();
  await expect
    .poll(() =>
      scroller.evaluate(
        (element) => Math.abs(element.scrollTop),
      )
    )
    .toBeLessThanOrEqual(2);
  await lastBlock
    .getByRole("button", { name: "Format JSON" })
    .evaluate((button) => button.click());
  await expect(lastBlock.getByRole("button", { name: "Stop formatting JSON" }))
    .toHaveAttribute("aria-pressed", "true");

  await firstPre.evaluate((pre) => {
    pre.scrollLeft = 0;
  });
  await finalMarkdown.scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, testInfo, "task-code-block-toolbar");
  expect(scenario.pageErrors).toEqual([]);
});

test("copies each block exactly with bounded success and retryable failure", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await seedCodeBlockTask(page, "thread_code_copy");
  const finalMarkdown = page.locator(
    'caffold-task-assistant-message[data-message-phase="final"] caffold-task-markdown',
  );
  const blocks = finalMarkdown.locator("caffold-task-code-block");
  const firstBlock = blocks.nth(0);
  const secondBlock = blocks.nth(1);
  const firstCopy = firstBlock.locator('button[data-code-action="copy"]');
  const secondCopy = secondBlock.locator('button[data-code-action="copy"]');
  const firstPre = firstBlock.locator("pre");
  await page.evaluate(async () => (await import("/assets/localization.js")).applyDisplayLocale("es"));
  await expect(firstCopy).toHaveAccessibleName("Copiar código");
  await expect(firstCopy.locator("svg rect")).toBeVisible();

  await firstPre.evaluate((pre) => {
    pre.scrollLeft = 70;
  });
  const scrollLeft = await firstPre.evaluate((pre) => pre.scrollLeft);
  const requests = [];
  page.on("request", (request) => {
    if (["fetch", "xhr"].includes(request.resourceType())) {
      requests.push(request.url());
    }
  });
  await page.clock.install();
  const pausedAt = await page.evaluate(() => Date.now() + 60_000);
  await page.clock.pauseAt(pausedAt);

  await firstCopy.focus();
  expect(
    await firstCopy.evaluate((button) => button.getRootNode().activeElement === button),
  ).toBe(true);
  await page.keyboard.press("Enter");
  await expect(firstCopy).toHaveAccessibleName("Copiado");
  await expect(firstCopy.locator('svg path[d="m20 6-11 11-5-5"]')).toBeVisible();
  await page.evaluate(async () => (await import("/assets/localization.js")).applyDisplayLocale("en"));
  await expect(firstCopy).toHaveAttribute("aria-label", "Copied");
  await expect(firstBlock.locator(".code-block-label")).toHaveText("Copied");
  const firstStatus = firstBlock.locator(".code-block-status");
  const secondStatus = secondBlock.locator(".code-block-status");
  await expect(firstStatus).toHaveAttribute("role", "status");
  await expect(firstStatus).toHaveAttribute("aria-live", "polite");
  await expect(firstStatus).toHaveText("Copied");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(FIRST_CODE);
  await expect.poll(() => firstPre.evaluate((pre) => pre.scrollLeft)).toBe(scrollLeft);
  expect(
    await firstCopy.evaluate((button) => button.getRootNode().activeElement === button),
  ).toBe(true);
  expect(requests).toEqual([]);

  await scrollIntoConversationView(secondBlock);
  await activateActionHint(page, /Copy code$/);
  await expect(secondCopy).toHaveAttribute("aria-label", "Copied");
  await expect(firstCopy).toHaveAttribute("aria-label", "Copied");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(SECOND_CODE);
  await page.clock.fastForward(1_799);
  await expect(firstCopy).toHaveAttribute("aria-label", "Copied");
  await expect(secondCopy).toHaveAttribute("aria-label", "Copied");
  await page.clock.fastForward(1);
  await expect(firstCopy).toHaveAttribute("aria-label", "Copy code");
  await expect(secondCopy).toHaveAttribute("aria-label", "Copy code");
  await expect(firstBlock.locator(".code-block-label")).toHaveText("rust");
  await expect(secondBlock.locator(".code-block-label")).toHaveText("Plain text");
  await expect(firstStatus).toBeEmpty();
  await expect(secondStatus).toBeEmpty();

  await page.evaluate(() => {
    window.__codeCopyAttempts = [];
    window.__failNextCodeCopy = true;
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async (text) => {
        window.__codeCopyAttempts.push(text);
        if (window.__failNextCodeCopy) {
          window.__failNextCodeCopy = false;
          throw new Error("fixture clipboard failure");
        }
      },
    });
  });

  await secondCopy.click();
  await expect(secondCopy).toHaveAttribute(
    "aria-label",
    "Copy failed. Retry copy code",
  );
  await expect(secondBlock.locator(".code-block-label")).toHaveText(
    "Copy failed — retry",
  );
  await expect(secondStatus).toHaveText("Copy failed — retry");
  await expect(secondCopy).toBeEnabled();
  await page.clock.fastForward(1_799);
  await expect(secondCopy).toHaveAttribute(
    "aria-label",
    "Copy failed. Retry copy code",
  );
  await page.clock.fastForward(1);
  await expect(secondCopy).toHaveAttribute("aria-label", "Copy code");
  await expect(secondBlock.locator(".code-block-label")).toHaveText("Plain text");
  await expect(secondStatus).toBeEmpty();
  await secondCopy.click();
  await expect(secondCopy).toHaveAttribute("aria-label", "Copied");
  await expect
    .poll(() => page.evaluate(() => window.__codeCopyAttempts))
    .toEqual([SECOND_CODE, SECOND_CODE]);
  await page.clock.fastForward(1_800);
  await expect(secondCopy).toHaveAttribute("aria-label", "Copy code");
  expect(scenario.pageErrors).toEqual([]);
});

test("shows complete JSON formatted, and as written a press away", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await seedCodeBlockTask(page, "thread_code_json", { jsonBlock: true });
  const finalMarkdown = page.locator(
    'caffold-task-assistant-message[data-message-phase="final"] caffold-task-markdown',
  );
  const jsonBlock = finalMarkdown.locator("caffold-task-code-block").last();
  const format = jsonBlock.locator('button[data-code-action="format"]');
  const copy = jsonBlock.locator('button[data-code-action="copy"]');
  const shown = () => jsonBlock.locator("pre > code").evaluate((code) => code.textContent);
  await page.evaluate(() => {
    window.__copiedCode = [];
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async (text) => {
        window.__copiedCode.push(text);
      },
    });
  });

  await expect(jsonBlock.locator(".code-block-label")).toHaveText("json");
  await expect.poll(shown).toBe(FORMATTED_JSON);
  await expect(format).toHaveAccessibleName("Stop formatting JSON");
  await expect(format).toHaveAttribute("title", "Stop formatting JSON");
  await expect(format).toHaveAttribute("aria-pressed", "true");
  await expect(format.locator('svg path[d^="M8 3H7"]')).toBeVisible();
  await copy.click();
  await expect.poll(() => page.evaluate(() => window.__copiedCode)).toEqual([FORMATTED_JSON]);

  await scrollIntoConversationView(jsonBlock);
  await activateActionHint(page, /Stop formatting JSON$/);
  await expect(format).toHaveAccessibleName("Format JSON");
  await expect(format).toHaveAttribute("aria-pressed", "false");
  // As written is the fence's code, its last line break included.
  await expect.poll(shown).toBe(`${COMPACT_JSON}\n`);
  await copy.click();
  await expect
    .poll(() => page.evaluate(() => window.__copiedCode))
    .toEqual([FORMATTED_JSON, `${COMPACT_JSON}\n`]);

  await format.click();
  await expect(format).toHaveAttribute("aria-pressed", "true");
  await expect.poll(shown).toBe(FORMATTED_JSON);
  await page.evaluate(async () => (await import("/assets/localization.js")).applyDisplayLocale("ko"));
  await expect(format).toHaveAccessibleName("JSON 정리 끄기");
  await expect(format).toHaveAttribute("title", "JSON 정리 끄기");
  await format.click();
  await expect(format).toHaveAccessibleName("JSON 정리");
  await page.evaluate(async () => (await import("/assets/localization.js")).applyDisplayLocale("en"));
  await expect(format).toHaveAccessibleName("Format JSON");
  expect(scenario.pageErrors).toEqual([]);
});

test("judges a fence by its whole text once the fence closes", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await seedCodeBlockTask(page, "thread_code_json_fence");
  await page.evaluate(() => {
    const shell = document.createElement("div");
    shell.id = "json-fence-probe-shell";
    shell.style.cssText = "position:fixed;left:-1000px;top:0;width:480px";
    const markdown = document.createElement("caffold-task-markdown");
    markdown.id = "json-fence-probe";
    markdown.setAttribute("code-block-controls", "");
    markdown.markdown = '```json\n{"name":"Note",';
    shell.append(markdown);
    document.body.append(shell);
  });
  const probe = page.locator("#json-fence-probe");
  const blocks = probe.locator("caffold-task-code-block");
  const shown = (block) => block.locator("pre > code").evaluate((code) => code.textContent);
  await expect(probe).toHaveAttribute("data-render-state", "markdown");
  await expect.poll(() => shown(blocks.first())).toContain('{"name":"Note",');

  // Whole JSON in a fence still being written stays as it arrives.
  await probe.evaluate((markdown) => {
    window.__jsonFenceBlock = markdown.shadowRoot.querySelector("caffold-task-code-block");
    markdown.markdown += '"id":12345678901234567890}';
  });
  await expect
    .poll(async () => (await shown(blocks.first())).trim())
    .toBe('{"name":"Note","id":12345678901234567890}');
  await expect(blocks.first().locator('[data-code-action="format"]')).toHaveCount(0);

  await probe.evaluate((markdown) => {
    markdown.markdown += "\n```\n";
  });
  await expect
    .poll(() => shown(blocks.first()))
    .toBe('{\n  "name": "Note",\n  "id": 12345678901234567890\n}');
  await expect(blocks.first().getByRole("button", { name: "Stop formatting JSON" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(
    await probe.evaluate((markdown) =>
      markdown.shadowRoot.querySelector("caffold-task-code-block") === window.__jsonFenceBlock
    ),
  ).toBe(true);

  // A fence inside a list item closes the same way, even when its code ends
  // in the line break before the closing fence and so stays the same.
  await probe.evaluate((markdown) => {
    markdown.markdown = '1. Notes:\n\n   ```json\n   {"notes":[]}\n';
  });
  await expect.poll(() => shown(blocks.first())).toBe('{"notes":[]}\n');
  await expect(blocks.first().locator('[data-code-action="format"]')).toHaveCount(0);
  await probe.evaluate((markdown) => {
    window.__jsonFenceBlock = markdown.shadowRoot.querySelector("caffold-task-code-block");
    markdown.markdown += "   ```\n";
  });
  await expect.poll(() => shown(blocks.first())).toBe('{\n  "notes": []\n}');
  expect(
    await probe.evaluate((markdown) =>
      markdown.shadowRoot.querySelector("caffold-task-code-block") === window.__jsonFenceBlock
    ),
  ).toBe(true);

  // The fence's name decides nothing: unnamed JSON Lines records part by a
  // blank line, while JSON already indented, TOML, and a `json` fence with a
  // comment stay as written.
  const toml = '[package]\nname = "caffold"\n';
  const indented = '{\n  "a": 1\n}\n';
  const commented = '{\n  // the note\n  "a":1\n}\n';
  await probe.evaluate((markdown, fences) => {
    markdown.markdown = fences
      .map(([name, source]) => "```" + name + "\n" + source + "```")
      .join("\n\n");
  }, [["", '{"a":1}\n{"b":[]}\n'], ["json", indented], ["toml", toml], ["json", commented]]);
  await expect(blocks).toHaveCount(4);
  await expect(probe.locator(".code-block-label")).toHaveText(["Plain text", "json", "toml", "json"]);
  await expect.poll(() => shown(blocks.first())).toBe('{\n  "a": 1\n}\n\n{\n  "b": []\n}');
  await expect(blocks.first().locator('[data-code-action="format"]')).toHaveCount(1);
  for (const [index, source] of [indented, toml, commented].entries()) {
    const block = blocks.nth(index + 1);
    await expect.poll(() => shown(block)).toBe(source);
    await expect(block.locator('[data-code-action="format"]')).toHaveCount(0);
  }
  expect(scenario.pageErrors).toEqual([]);
});

test("keeps excluded conversation surfaces plain", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await seedCodeBlockTask(page, "thread_code_exclusions", {
    activeThinking: true,
  });
  const thinking = page.locator(".task-thinking caffold-task-markdown");
  await expect(thinking).toHaveAttribute("data-render-state", "markdown");
  await expect(thinking).not.toHaveAttribute("code-block-controls", "");
  await expect(thinking.locator("pre > code")).toHaveText("thinking-only\n");
  await expect(thinking.locator("caffold-task-code-block")).toHaveCount(0);
  // A message the agent wrote mid-turn is the same excluded surface whether the
  // conversation lists it or a finished turn folds it into its work details.
  const interim = page.locator(
    'caffold-task-assistant-message[data-message-phase="progress"] caffold-task-markdown',
  );
  await expect(interim).toHaveCount(2);
  await expect(
    page.locator(
      'caffold-task-assistant-message[data-message-phase="progress"] caffold-task-markdown[code-block-controls]',
    ),
  ).toHaveCount(0);
  await expect(interim.locator("pre > code")).toHaveText([
    "interim-only\n",
    "interim-only\n",
  ]);
  await expect(interim.locator("caffold-task-code-block")).toHaveCount(0);
  await expect(page.locator(".task-turn-work [data-code-action]")).toHaveCount(0);
  await expect(page.locator(".task-command [data-code-action]")).toHaveCount(0);
  expect(scenario.pageErrors).toEqual([]);
});

async function activateFirstActionHint(page, accessibleName) {
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("f");
  const dialog = actionHintDialog(page);
  await expect(dialog).toBeVisible();
  const badge = dialog.getByRole("button", {
    name: accessibleName,
  }).first();
  await expect(badge).toBeVisible();
  const code = await badge.getAttribute("data-action-hint-code");
  expect(code).toMatch(/^[A-Z]+$/);
  await page.keyboard.type(code.toLowerCase());
  await expect(dialog).toBeHidden();
}

test("keeps Markdown fallback text plain", { tag: "@server-changes" }, async ({ page }) => {
  const scenario = await seedCodeBlockTask(page, "thread_code_fallback");
  // Without its Markdown renderer, Markdown shows its text as written.
  await page.route("https://cdn.jsdelivr.net/npm/@pierre/words@**", (route) =>
    route.abort(),
  );
  await page.reload();
  const source = "```rust\nfn fallback() {}\n```";
  await page.evaluate((markdown) => {
    const fallback = document.createElement("caffold-task-markdown");
    fallback.id = "markdown-fallback-probe";
    fallback.setAttribute("code-block-controls", "");
    fallback.markdown = markdown;
    document.body.append(fallback);
  }, source);
  const fallback = page.locator("#markdown-fallback-probe");
  await expect(fallback).toHaveAttribute("data-render-state", "plain");
  await expect(fallback.locator(".markdown-fallback")).toHaveText(source);
  await expect(fallback.locator("caffold-task-code-block, [data-code-action]"))
    .toHaveCount(0);
  expect(scenario.pageErrors).toEqual([]);
});

test("keeps opt-in code blocks current across rerenders", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await seedCodeBlockTask(page, "thread_code_rerender");

  await page.evaluate((rawLabel) => {
    const shell = document.createElement("div");
    shell.id = "standalone-code-block-probe";
    shell.style.cssText = "position:fixed;left:-1000px;top:0;width:128px";
    const markdown = document.createElement("caffold-task-markdown");
    markdown.id = "standalone-markdown-probe";
    markdown.setAttribute("code-block-controls", "");
    markdown.markdown = "```text\nstale\n```";
    shell.append(markdown);
    document.body.append(shell);
    markdown.markdown = "```rust\nolder\n```";
    markdown.markdown = "```" + rawLabel + "\nfresh\n```";
  }, RAW_LABEL);

  const probe = page.locator("#standalone-markdown-probe");
  await expect(probe).toHaveAttribute("data-render-state", "markdown");
  await expect(probe.locator("caffold-task-code-block")).toHaveCount(1);
  await expect(probe.locator(".code-block-label")).toHaveText(RAW_LABEL);
  await expect(probe.locator("pre > code")).toHaveText("fresh\n");
  await expect(probe.getByRole("button", { name: "Copy code" })).toHaveCount(1);
  await expect(probe.getByRole("button", { name: "Wrap code lines" })).toHaveCount(1);
  const standaloneGeometry = await probe.evaluate((markdown) => {
    const wrapper = markdown.shadowRoot.querySelector(
      "caffold-task-code-block",
    );
    const header = wrapper.shadowRoot.querySelector(".code-block-header");
    const actions = header.querySelector(":scope > .code-block-actions");
    return {
      actionsInside: actions.getBoundingClientRect().right <=
        header.getBoundingClientRect().right + 0.5,
      wrapperInside: wrapper.scrollWidth <= wrapper.clientWidth,
    };
  });
  expect(standaloneGeometry).toEqual({
    actionsInside: true,
    wrapperInside: true,
  });

  await page.evaluate(() => {
    let release;
    window.__pendingCodeCopy = new Promise((resolve) => {
      release = resolve;
    });
    window.__releaseCodeCopy = release;
    window.__standaloneCopyCalls = 0;
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async () => {
        window.__standaloneCopyCalls += 1;
        await window.__pendingCodeCopy;
      },
    });
  });
  await probe.getByRole("button", { name: "Copy code" }).evaluate((button) => {
    button.click();
  });
  await expect(probe.getByRole("button", { name: "Copying code" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await probe.evaluate((markdown) => {
    markdown.markdown = "```text\ncurrent\n```";
  });
  await expect(probe.locator("pre > code")).toHaveText("current\n");
  await page.evaluate(() => window.__releaseCodeCopy());
  await expect(probe.getByRole("button", { name: "Copy code" })).toBeEnabled();
  await expect(probe.locator(".code-block-label")).toHaveText("text");
  await expect(probe.locator("caffold-task-code-block")).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => window.__standaloneCopyCalls)).toBe(1);

  const previewButton = probe.getByRole("button", { name: "Preview Markdown" });
  await expect(previewButton).toHaveCount(0);
  await probe.evaluate((markdown) => {
    markdown.markdown = "```md\n# fresh\n```";
  });
  await expect(probe.locator(".code-block-label")).toHaveText("md");
  await expect(previewButton).toHaveCount(1);
  await probe.evaluate((markdown) => {
    markdown.markdown = "```text\ncurrent\n```";
  });
  await expect(probe.locator(".code-block-label")).toHaveText("text");
  await expect(previewButton).toHaveCount(0);
  expect(scenario.pageErrors).toEqual([]);
});

async function toolbarGeometry(block) {
  return block.evaluate((wrapper) => {
    const header = wrapper.shadowRoot.querySelector(".code-block-header");
    const label = header.querySelector(":scope > .code-block-label");
    const buttons = [
      ...header.querySelectorAll(".code-block-actions > button"),
    ];
    const wrapperBox = wrapper.getBoundingClientRect();
    const headerBox = header.getBoundingClientRect();
    const labelBox = label.getBoundingClientRect();
    const buttonBoxes = buttons.map((button) => button.getBoundingClientRect());
    return {
      actions: buttons.map((button) => button.dataset.codeAction),
      buttonSizes: buttonBoxes.map((box) => ({
        height: Math.round(box.height),
        width: Math.round(box.width),
      })),
      contained:
        headerBox.left >= wrapperBox.left - 0.5 &&
        headerBox.right <= wrapperBox.right + 0.5 &&
        buttonBoxes.every(
          (box) =>
            box.left >= headerBox.left - 0.5 &&
            box.right <= headerBox.right + 0.5,
        ),
      endOffsets: buttonBoxes.map((box) => Math.round(headerBox.right - box.right)),
      gaps: buttonBoxes.slice(1).map((box, index) =>
        Math.round(box.left - buttonBoxes[index].right)
      ),
      labelDoesNotOverlap: labelBox.right <= buttonBoxes[0].left + 0.5,
      minimumTarget: Math.min(
        ...buttonBoxes.flatMap((box) => [box.width, box.height]),
      ),
      scrollContained: wrapper.scrollWidth <= wrapper.clientWidth,
    };
  });
}

async function scrollIntoConversationView(target) {
  await target.evaluate((element, scrollport) => {
    if (!scrollport) {
      throw new Error("Code block has no Conversation scroll owner");
    }
    const before = {
      left: scrollport.scrollLeft,
      top: scrollport.scrollTop,
    };
    return new Promise((resolve) => {
      const handleScroll = () => resolve();
      scrollport.addEventListener("scroll", handleScroll, { once: true });
      element.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (
        scrollport.scrollLeft === before.left &&
        scrollport.scrollTop === before.top
      ) {
        scrollport.removeEventListener("scroll", handleScroll);
        resolve();
      }
    });
  }, await target.page().locator(".task-conversation-scroll").elementHandle());
}

async function seedCodeBlockTask(
  page,
  threadId,
  { activeThinking = false, markdownBlock = false, jsonBlock = false } = {},
) {
  const scenario = await installTaskLoopFixture(page, {
    threadId,
    completedAssistantResponse: [
      "## Code controls",
      "",
      "Inline `inline-only` code stays outside the toolbar.",
      "",
      "```rust",
      ...FIRST_CODE.slice(0, -1).split("\n"),
      "```",
      "",
      "```",
      ...SECOND_CODE.slice(0, -1).split("\n"),
      "```",
      "",
      ...(markdownBlock
        ? ["```markdown", ...MARKDOWN_SOURCE.slice(0, -1).split("\n"), "```", ""]
        : []),
      ...(jsonBlock ? ["```json", COMPACT_JSON, "```", ""] : []),
      '<button aria-label="Injected control">Untrusted control</button>',
      '<caffold-task-code-block data-code-wrap="on">',
      '<button aria-label="Injected component control">Untrusted component</button>',
      "</caffold-task-code-block>",
    ].join("\n"),
  });
  await scenario.seedCompletedTask();

  scenario.events = scenario.events.map((event) => {
    if (event.id === "event_1_user") {
      return {
        ...event,
        payload: {
          ...event.payload,
          text: [
            "# Files mentioned by the user:",
            "",
            "## planner-layout.png: /tmp/planner-layout.png",
            "",
            "## My request for Codex:",
            "Run this command:",
            "",
            "```sh",
            "printf '<user>&'",
            "```",
          ].join("\n"),
        },
      };
    }
    if (event.id === "item-9") {
      return {
        ...event,
        payload: {
          ...event.payload,
          text: "Interim output\n\n```markdown\ninterim-only\n```",
        },
      };
    }
    return event;
  });

  if (activeThinking) {
    scenario.events = [
      ...scenario.events,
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
          summary: ["Thinking details\n\n```markdown\nthinking-only\n```"],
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
          text: "Interim output\n\n```markdown\ninterim-only\n```",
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

  await page.goto("/tasks/" + scenario.threadId);
  await expect(
    page.locator(
      'caffold-task-assistant-message[data-message-phase="final"] caffold-task-markdown',
    ),
  ).toHaveAttribute("data-render-state", "markdown");
  return scenario;
}
