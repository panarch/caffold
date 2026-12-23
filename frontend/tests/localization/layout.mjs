import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "@playwright/test";
import { installExternalModuleDefaults } from "../e2e/support/browser-defaults.js";

const frontend = new URL("../../", import.meta.url);
const build = new URL("../unit-build/", import.meta.url);

test("translated Note details, workspace tabs and Task ages fit at the narrow viewport", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await installExternalModuleDefaults(page);
  await page.route("http://caffold.test/**", serveComponent);
  await page.goto("http://caffold.test/");

  const locales = await page.evaluate(async () => {
    const { displayLanguages } = await import("/assets/localization.js");
    await import("/assets/pages/(task-workspace)/notes/components/info.js");
    await import("/assets/pages/(task-workspace)/components/navigation.js");
    await import("/assets/pages/(task-workspace)/tasks/components/active-task-list/components/section/components/row.js");

    const tabs = document.createElement("caffold-task-workspace-navigation");
    document.body.append(tabs);
    await tabs.updateComplete;

    const taskRow = document.createElement("caffold-active-task-row");
    taskRow.style.setProperty("--task-repository-indent", "0px");
    taskRow.style.fontSize = "var(--task-list-font-size)";
    // The workspace supplies the mobile edge inset inherited by the actual row.
    const container = document.createElement("div");
    document.body.append(container);
    const workspace = container.attachShadow({ mode: "open" });
    workspace.adoptedStyleSheets = [(await import("/assets/pages/(task-workspace)/layout.css.js")).default];
    workspace.append(taskRow);
    taskRow.setSnapshot({
      task: { taskId: "example", title: "Example", worktree: true,
        lastCompletedMs: Date.now() - 11 * 30 * 86400000 },
      taskOperations: { blocked: false }, selectedTaskId: "",
      reorderMode: false, reorderable: false, pending: false,
    });

    const info = document.createElement("caffold-notes-info");
    info.note = {
      id: "example", name: "Example", content: "# Example", location: [],
      createdAtMs: 1, updatedAtMs: 2,
      createdBy: { state: "deleted" }, updatedBy: { state: "deleted" },
    };
    document.body.append(info);
    await info.updateComplete;
    info.shadowRoot.querySelector("button").click();
    return Object.keys(displayLanguages);
  });

  const navigationLabels = () => page.locator("[data-workspace-mode]").evaluateAll((tabs) =>
    tabs.map((button) => {
      const label = button.lastElementChild;
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      const room = button.getBoundingClientRect();
      return {
        label: label.textContent,
        lines: new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size,
        fits: label.scrollWidth <= label.clientWidth && text.left >= room.left && text.right <= room.right,
      };
    }),
  );

  for (const locale of locales) {
    await page.evaluate(async (language) => {
      const { applyDisplayLocale } = await import("/assets/localization.js");
      applyDisplayLocale(language);
      await new Promise(requestAnimationFrame);
      await document.fonts.ready;
    }, locale);

    if (locale !== "ja" && !locale.startsWith("zh-")) {
      const wrapping = await page.evaluate(() => {
        const paragraph = document.createElement("p");
        const words = ["언어", "설정화면", "App", "abcdefghijklmnopqrstuvwxyz0123456789"];
        paragraph.textContent = words.join(" ");
        paragraph.style.width = "max-content";
        document.body.append(paragraph);
        const ranges = words.map((word) => {
          const index = paragraph.textContent.indexOf(word);
          const range = document.createRange();
          range.setStart(paragraph.firstChild, index);
          range.setEnd(paragraph.firstChild, index + word.length);
          return range;
        });
        paragraph.style.width = Math.ceil(ranges[1].getBoundingClientRect().width) + "px";
        const result = {
          lines: ranges.map((range) => range.getClientRects().length),
          wordOnNextLine: ranges[0].getBoundingClientRect().bottom <= ranges[1].getBoundingClientRect().top + 1,
          fits: paragraph.scrollWidth <= paragraph.clientWidth,
        };
        paragraph.remove();
        return result;
      });
      assert.deepEqual(wrapping.lines.slice(0, 3), [1, 1, 1], locale);
      assert.ok(wrapping.wordOnNextLine && wrapping.lines[3] > 1 && wrapping.fits, JSON.stringify({ locale, wrapping }));
    }

    for (const result of await navigationLabels()) {
      assert.ok(result.lines === 1 && result.fits, JSON.stringify({ locale, ...result }));
    }

    const elapsed = await page.locator("time.task-row-time").evaluate((time) => {
      const range = document.createRange();
      range.selectNodeContents(time);
      const { left, right } = range.getBoundingClientRect();
      const icon = time.parentElement.querySelector(".task-row-worktree").getBoundingClientRect();
      const row = time.closest("button").getBoundingClientRect();
      const fits = getComputedStyle(time.closest("button")).direction === "rtl"
        ? right <= icon.left && left >= row.left
        : left >= icon.right && right <= row.right;
      return { label: time.textContent, lines: range.getClientRects().length, fits };
    });
    assert.ok(elapsed.lines === 1 && elapsed.fits,
      JSON.stringify({ locale, viewport: page.viewportSize(), ...elapsed }));

    for (const action of ["copy-path", "copy-markdown"]) {
      const row = page.locator(`.notes-info-${action}-button`);
      await assertCopyRowFits(row, { locale, action, viewport: page.viewportSize() });
    }
  }

  await page.setViewportSize({ width: 933, height: 700 });
  await page.evaluate(async () => {
    const { applyDisplayLocale } = await import("/assets/localization.js");
    applyDisplayLocale("es");
    // The floating tabs in the narrowest navigation pane: 280px less the
    // panel's insets and the pane's end border.
    document.body.style.container = "task-workspace / inline-size";
    document.querySelector("caffold-task-workspace-navigation").style.maxWidth = "259px";
    await new Promise(requestAnimationFrame);
  });
  assert.deepEqual(await navigationLabels(), [
    { label: "Bots", lines: 1, fits: true },
    { label: "Tareas", lines: 1, fits: true },
    { label: "Notas", lines: 1, fits: true },
    { label: "Ajustes", lines: 1, fits: true },
  ]);

  await page.getByRole("button", { name: "Ajustes" }).locator("span").last().evaluate((label) => {
    label.textContent = "Configuración";
  });
  assert.deepEqual((await navigationLabels()).at(-1), {
    label: "Configuración", lines: 1, fits: false,
  });
  assert.equal(await page.getByRole("button", { name: "Configuración" }).count(), 1);

  // Prove the measurement also detects clipping: constrain the same real
  // label after the supported languages have passed.
  const clipped = page.locator(".notes-info-copy-path-button");
  await clipped.locator(".notes-info-copy-path-label").evaluate((label) => {
    label.style.maxWidth = "1px";
    label.style.whiteSpace = "nowrap";
  });
  await assert.rejects(assertCopyRowFits(clipped, { action: "copy-path", width: 1 }), assert.AssertionError);
});

test("Japanese and Chinese text wrap at normal break points without stranding punctuation", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await page.route("http://caffold.test/**", serveComponent);
  await page.goto("http://caffold.test/");

  const samples = [
    { language: "ja", text: "日本語、表示言語を選びます。" },
    { language: "zh-Hans", text: "简体字，选择显示语言。" },
    { language: "zh-Hant", text: "繁體字，選擇顯示語言。" },
  ];
  for (const sample of samples) {
    const result = await page.evaluate(async ({ language, text }) => {
      const { applyDisplayLocale } = await import("/assets/localization.js");
      applyDisplayLocale(language);
      const paragraph = document.createElement("p");
      paragraph.textContent = text;
      paragraph.style.width = "max-content";
      document.body.append(paragraph);
      await document.fonts.ready;
      const range = document.createRange();
      range.setStart(paragraph.firstChild, 0);
      range.setEnd(paragraph.firstChild, 3);
      paragraph.style.width = Math.ceil(range.getBoundingClientRect().width) + "px";
      const lines = Array.from(paragraph.textContent, (_, index) => {
        range.setStart(paragraph.firstChild, index);
        range.setEnd(paragraph.firstChild, index + 1);
        return range.getBoundingClientRect().top;
      });
      const result = {
        lineBreak: getComputedStyle(paragraph).lineBreak,
        fits: paragraph.scrollWidth <= paragraph.clientWidth,
        wrapsBeforePunctuation: lines[2] > lines[1] && lines[2] === lines[3],
        lastPeriodStaysWithText: lines.at(-1) === lines.at(-2),
      };
      paragraph.remove();
      return result;
    }, sample);
    assert.deepEqual(result, {
      lineBreak: "strict",
      fits: true,
      wrapsBeforePunctuation: true,
      lastPeriodStaysWithText: true,
    }, sample.language);
  }
});

test("the open Bot list menu keeps all three choices in the phone viewport when the language changes", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await installExternalModuleDefaults(page);
  await page.route("http://caffold.test/**", serveComponent);
  await page.goto("http://caffold.test/");

  const languages = await page.evaluate(async () => {
    const { displayLanguages } = await import("/assets/localization.js");
    await import("/assets/pages/(task-workspace)/bots/components/navigator.js");
    const container = document.createElement("div");
    document.body.append(container);
    const workspace = container.attachShadow({ mode: "open" });
    workspace.adoptedStyleSheets = [(await import("/assets/pages/(task-workspace)/layout.css.js")).default];
    workspace.append(document.createElement("caffold-bot-navigator"));
    return Object.keys(displayLanguages);
  });
  const nav = page.locator("caffold-bot-navigator");
  await nav.locator("header .tool").click();

  for (const language of languages) {
    const bounds = await nav.evaluate(async (element, language) => {
      const { applyDisplayLocale } = await import("/assets/localization.js");
      applyDisplayLocale(language);
      await new Promise(requestAnimationFrame);
      await document.fonts.ready;

      const menu = element.shadowRoot.querySelector(":popover-open");
      const { left, right } = menu.getBoundingClientRect();
      const choices = Array.from(menu.querySelectorAll("button"), (button) => ({
        label: button.innerText,
        fits: button.scrollWidth <= button.clientWidth && button.scrollHeight <= button.clientHeight,
      }));
      return { left, right, choices };
    }, language);
    assert.equal(bounds.choices.length, 3);
    assert.ok(bounds.left >= 0 && bounds.right <= page.viewportSize().width &&
      bounds.choices.every((choice) => choice.fits), JSON.stringify({ language, bounds }));
  }
});

test("source and Diff line numbers keep every digit on one line", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  await installExternalModuleDefaults(page);
  await page.route("http://caffold.test/**", serveComponent);
  await page.goto("http://caffold.test/");
  await page.evaluate(async () => {
    const { applyDisplayLocale } = await import("/assets/localization.js");
    applyDisplayLocale("ar");
    await import("/assets/components/file-viewer/components/code-viewer.js");
    await import("/assets/components/file-viewer/components/diff-viewer.js");
    const code = document.createElement("caffold-code-viewer");
    code.file = { content: "\n".repeat(146) };
    const diff = document.createElement("caffold-diff-viewer");
    diff.diff = { diff: "@@ -99999 +100000 @@\n-old\n+new" };
    document.body.append(code, diff);
    await Promise.all([code.updateComplete, diff.updateComplete]);
    await document.fonts.ready;
  });

  await assertLineNumberFits(page.locator('[data-line-number="147"] .line-number'), "147");
  await page.locator("caffold-code-viewer").evaluate(async (viewer) => {
    viewer.wrap = true;
    viewer.file = { content: "\n".repeat(999) };
    await viewer.updateComplete;
  });
  await assertLineNumberFits(page.locator('[data-line-number="1000"] .line-number'), "1000");
  await assertLineNumberFits(page.locator(".diff-row-removed .diff-old-line"), "99999");
  await assertLineNumberFits(page.locator(".diff-row-added .diff-new-line"), "100000");
});

async function assertLineNumberFits(locator, digits) {
  const result = await locator.evaluate((number) => {
    const range = document.createRange();
    range.selectNodeContents(number);
    const lines = range.getClientRects().length;
    const ink = range.getBoundingClientRect();
    const cell = number.getBoundingClientRect();
    const style = getComputedStyle(number);
    const left = cell.left + parseFloat(style.paddingLeft);
    const right = cell.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
    // Force less space than the digits need to exercise the no-wrap rule.
    number.style.width = "1ch";
    const constrainedLines = range.getClientRects().length;
    number.style.removeProperty("width");
    return {
      digits: number.textContent,
      lines,
      constrainedLines,
      fits: ink.left >= left - 0.1 && ink.right <= right + 0.1,
    };
  });
  assert.deepEqual(result, { digits, lines: 1, constrainedLines: 1, fits: true });
}

async function assertCopyRowFits(row, context) {
  const measurements = await row.evaluate((button) => {
    const [icon, label, description] = button.children;
    const bounds = (part) => {
      const { left, right, top, bottom } = part.getBoundingClientRect();
      return { left, right, top, bottom, scroll: part.scrollWidth, width: part.clientWidth };
    };
    const popover = button.getRootNode().host.closest("[popover]");
    const rtl = getComputedStyle(button).direction === "rtl";
    return { panel: bounds(popover), icon: bounds(icon), label: bounds(label), description: bounds(description), rtl };
  });

  const { panel, icon, label, description, rtl } = measurements;
  const details = JSON.stringify({ ...context, ...measurements });
  assert.ok(label.width > 0 && description.width > 0, details);
  assert.ok(label.scroll <= label.width && description.scroll <= description.width, details);
  assert.ok(rtl ? icon.left >= label.right && label.right === description.right
    : icon.right <= label.left && label.left === description.left, details);
  assert.ok(label.bottom <= description.top && description.left >= panel.left && description.right <= panel.right, details);
}

// Use the app's import map, compiled modules, scoped CSS and fonts. Only the
// controls under measurement are mounted, with no Rust server to build.
async function serveComponent(route) {
  const path = new URL(route.request().url()).pathname.slice(1);
  if (!path) {
    const index = await readFile(new URL("index.html", frontend), "utf8");
    const importMap = index.match(/<script type="importmap">[\s\S]*?<\/script>/)[0];
    return route.fulfill({ contentType: "text/html", body:
      `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/assets/styles.css">${importMap}<body></body></html>` });
  }
  if (path === "icons/default/caffold.png") {
    return route.fulfill({
      contentType: "image/png",
      body: await readFile(new URL("assets/icons/caffold.png", frontend)),
    });
  }
  const asset = path.slice("assets/".length);
  if (asset.endsWith(".css.js")) {
    const css = await readFile(new URL(asset.slice(0, -3), frontend), "utf8");
    return route.fulfill({ contentType: "text/javascript", body:
      `const sheet = new CSSStyleSheet(); sheet.replaceSync(${JSON.stringify(css)}); export default sheet;` });
  }
  if (/^(?:lit(?:-element|-html)?|@lit|tslib)\//.test(asset)) {
    return route.fulfill({ body: await readFile(new URL("node_modules/" + asset, frontend)), contentType: "text/javascript" });
  }
  const file = asset.endsWith(".js") ? new URL(asset, build)
    : new URL(asset.startsWith("fonts/") ? "assets/" + asset : asset, frontend);
  return route.fulfill({ body: await readFile(file), contentType:
    asset.endsWith(".js") ? "text/javascript" : asset.endsWith(".css") ? "text/css" : "font/woff2" });
}
