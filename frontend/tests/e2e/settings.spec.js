import { expect, test } from "@playwright/test";
import {
  actionHintDialog,
  activateActionHint,
  enterActionHints,
  workspaceOcclusionTargets,
  workspaceTargets,
} from "./support/action-hints.js";
import { focusLook, pointerHovers } from "./support/focus-look.js";
import {
  installBrowserDefaults,
  mockClaudeStatus,
  mockClaudeUpdates,
  mockCodexStatus,
  mockCodexUpdates,
  mockGrokStatus,
} from "./support/browser-defaults.js";
import { setPageDisplayLocale } from "./support/display-locale.js";
import { importPageModule } from "./support/page-modules.js";
import {
  activeTaskProjection,
  archivedListTask,
  captureReviewScreenshot,
  installEventSourceMock,
  mockAgentModels,
} from "./support/task-fixtures.js";
import { formDialog } from "./support/form-dialog.js";

const SETTINGS_KEY = "caffold:settings";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

test("excludes covered Settings items and preserves navigation Hint activation", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installEventSourceMock(page, { autoOpen: true });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([]) })
  );
  await page.setViewportSize({ width: testInfo.project.name === "phone" ? 390 : 933, height: 320 });

  await page.goto("/settings");

  await expect(page.locator("caffold-task-workspace-navigation")).toBeVisible();
  await expect(page.locator('caffold-settings-navigator button[data-settings-section="appearance"]')).toBeVisible();
  // The final bootstrap route application closes an existing Hint session.
  await expect.poll(() => page.evaluate(() => {
    const snapshot = document.querySelector("caffold-app-shell")?.foregroundRecoverySnapshot;
    return snapshot?.lastTrigger === "bootstrap" ? snapshot.generation : 0;
  })).toBeGreaterThan(0);

  const initial = await workspaceOcclusionTargets(page.locator("caffold-settings-navigator"));
  expect(initial.clear.length).toBeGreaterThan(0);
  expect(initial.covered.length > 0).toBe(testInfo.project.name !== "phone");
  const dialog = await enterActionHints(page);
  for (const label of initial.covered) await expect(dialog.getByLabel(new RegExp(` — ${label}$`))).toHaveCount(0);
  for (const label of initial.clear) await expect(dialog.getByLabel(new RegExp(` — ${label}$`))).toBeVisible();
  await captureReviewScreenshot(page, testInfo, "floating-settings-hints");
  await dialog.getByLabel(/Open Tasks$/).click();
  await expect(page).toHaveURL("/");
});

test("uses active Settings page actions and only visible overflowing panes", { tag: "@all-viewports" }, async ({
  context,
  page,
}, testInfo) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: viewport.width, height: 340 });
  await page.route(/\/api\/codex\/mcp-diagnostics(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ available: false, threads: [] }),
    })
  );
  await page.goto("/settings/about");

  const workspaceSurface = page.locator(".task-workspace-surface");
  const about = page.locator("caffold-settings-about-page");
  const detailScroll = about.locator(":scope > .settings-content-scroll");
  const copy = about.getByRole("button", { name: "Copy diagnostics" });
  await expect(copy).toBeVisible();
  await detailScroll.evaluate(async (element) => {
    element.scrollTop = element.scrollHeight;
    await new Promise((resolve) => requestAnimationFrame(() =>
      requestAnimationFrame(resolve)
    ));
  });
  await workspaceSurface.focus();
  await page.keyboard.press("f");
  const hint = actionHintDialog(page);
  const copyHint = hint.getByRole("button", {
    name: / — Copy diagnostics$/,
  });
  await expect(copyHint).toBeVisible();
  if (testInfo.project.name === "phone") {
    await expect(hint.getByRole("button", { name: / — Back to settings$/ }))
      .toBeVisible();
  } else {
    await expect(hint.getByRole("button", { name: / — Back to settings$/ }))
      .toHaveCount(0);
  }
  const copyCode = await copyHint.getAttribute("data-action-hint-code");
  await page.keyboard.type(copyCode.toLowerCase());
  await expect(about.locator("[data-about-copy-status]")).toHaveText("Copied");

  await detailScroll.evaluate(async (element) => {
    element.scrollTop = 0;
    await new Promise((resolve) => requestAnimationFrame(() =>
      requestAnimationFrame(resolve)
    ));
  });
  await workspaceSurface.focus();
  await page.keyboard.press("s");
  const selector = page.locator("caffold-scroll-surface-selector > dialog:modal");
  const hud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );
  await expect.poll(() => detailScroll.evaluate((element) =>
    element.scrollHeight - element.clientHeight
  )).toBeGreaterThan(1);
  const before = await detailScroll.evaluate((element) => element.scrollTop);
  if (testInfo.project.name === "phone") {
    await expect(selector).toBeHidden();
    await expect(hud).toContainText("Scroll: About");
  } else {
    const navigatorScroll = page.locator(
      "caffold-settings-navigator > .settings-navigator-list",
    );
    await expect.poll(() => navigatorScroll.evaluate((element) =>
      element.scrollHeight - element.clientHeight
    )).toBeGreaterThan(1);
    await expect(selector).toBeVisible();
    await expect(selector.getByLabel(/^[A-Z]+ — Settings sections$/))
      .toBeVisible();
    const detail = selector.getByLabel(/^[A-Z]+ — About Caffold$/);
    await expect(detail).toBeVisible();
    await detail.click();
    await expect(hud).toContainText("Scroll: About");
  }
  await page.keyboard.press("j");
  await expect.poll(() => detailScroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(before);
  await page.keyboard.press("Escape");
  await expect(hud).toBeHidden();
});

test("leaving a Settings page rewinds its entry instead of stacking one", { tag: "@phone" }, async ({
  page,
}) => {
  await page.goto("/settings");
  const workspace = page.locator("caffold-settings-workspace");
  await page.locator('button[data-settings-section="appearance"]').click();
  await expect(page).toHaveURL("/settings/appearance");

  await workspace.getByRole("button", { name: "Back to settings" }).click();
  await expect(page).toHaveURL("/settings");

  // Rewound rather than stacked: the page it left is ahead of here, not behind.
  await page.goForward();
  await expect(page).toHaveURL("/settings/appearance");
});

test("a phone draws a Settings page's Back as its icon alone and its square on focus", { tag: "@phone" }, async ({
  page,
}) => {
  await page.goto("/settings/appearance");
  const back = page.locator("caffold-settings-workspace").getByRole("button", { name: "Back to settings" });
  await expect(back).toBeVisible();
  const square = () =>
    back.evaluate((button) => {
      const surface = getComputedStyle(button, "::before");
      return [surface.borderTopColor, surface.backgroundColor];
    });
  expect(await square()).toEqual(["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"]);

  await back.focus();
  await page.keyboard.press("Shift");
  const focused = await square();
  expect(focused[0]).not.toBe("rgba(0, 0, 0, 0)");
  expect(focused[1]).not.toBe("rgba(0, 0, 0, 0)");
});

test("stands a phone's Settings on the edge line, with this host's meerkat over the list and Back in its place on a page", { tag: "@phone" }, async ({
  page,
}) => {
  const box = (locator) => locator.evaluate((element) => element.getBoundingClientRect().toJSON());

  const textLeft = (locator) =>
    locator.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().left;
    });

  await page.goto("/settings");
  const navigator = page.locator("caffold-settings-navigator");
  const header = navigator.locator(".settings-navigator-header");
  const mark = header.locator("caffold-server-mark");
  await expect(mark).toBeVisible();
  const headerBox = await box(header);
  const markBox = await box(mark);
  const border = await header.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).borderBottomWidth));
  const line = markBox.left;
  const titleLine = await textLeft(header.locator(".settings-navigator-title"));
  // The meerkat stands on the header's bottom border, and the group names and
  // page icons start on its line.
  expect(markBox.bottom).toBeCloseTo(headerBox.bottom - border, 1);
  for (const label of await navigator.locator(".settings-navigator-group-label").all()) {
    expect(await textLeft(label)).toBeCloseTo(line, 1);
  }
  for (const icon of await navigator.locator("button[data-settings-section] .settings-navigator-item-icon-slot").all()) {
    expect((await box(icon)).left).toBeCloseTo(line, 1);
  }

  // A page's header is as tall, its Back stands where the meerkat does, and
  // its title starts where the list's does.
  await navigator.getByRole("button", { name: "Appearance" }).click();
  const workspace = page.locator("caffold-settings-workspace");
  const pageHeader = workspace.locator(".settings-workspace-detail-header");
  await expect(pageHeader.locator("h1")).toHaveText("Appearance");
  expect((await box(pageHeader)).height).toBeCloseTo(headerBox.height, 1);
  expect(
    (await box(workspace.getByRole("button", { name: "Back to settings" }).locator("svg"))).left,
  ).toBeCloseTo(line, 1);
  expect(await textLeft(pageHeader.locator("h1"))).toBeCloseTo(titleLine, 1);
});

test("choosing the Settings tab again brings its list back to the top", { tag: "@phone" }, async ({
  page,
}) => {
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: viewport.width, height: 340 });
  await page.goto("/settings");

  const list = page.locator("caffold-settings-navigator > .settings-navigator-list");
  await expect(list.locator('button[data-settings-section="about"]')).toBeAttached();
  const bottom = await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  });
  expect(bottom).toBeGreaterThan(0);

  await page
    .locator('caffold-task-workspace-navigation button[data-workspace-mode="settings"]')
    .click();

  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(page).toHaveURL("/settings");
});

test("choosing the Settings tab again over an open page returns to the list on a phone and keeps the page elsewhere", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: viewport.width, height: 340 });
  await page.goto("/settings");
  await page.locator('button[data-settings-section="appearance"]').click();
  await expect(page).toHaveURL("/settings/appearance");
  const settingsTab = page.locator(
    'caffold-task-workspace-navigation button[data-workspace-mode="settings"]',
  );

  if (testInfo.project.name === "phone") {
    await settingsTab.click();
    await expect(page).toHaveURL("/settings");
    await expect(page.locator("caffold-settings-navigator")).toBeVisible();
    // It goes where Back to settings goes, so the page is ahead of here.
    await page.goForward();
    await expect(page).toHaveURL("/settings/appearance");
  } else {
    const list = page.locator("caffold-settings-navigator > .settings-navigator-list");
    const bottom = await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    expect(bottom).toBeGreaterThan(0);
    await settingsTab.click();
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0);
    await expect(page).toHaveURL("/settings/appearance");
    await expect(page.locator("caffold-settings-appearance-page")).toBeVisible();
  }
});

test("keeps the Settings list's scroll and focus when its icons arrive", { tag: "@server-changes" }, async ({
  page,
}) => {
  const iconsRequested = Promise.withResolvers();
  const iconsReleased = Promise.withResolvers();
  await page.route("https://esm.sh/lucide@1.22.0", async (route) => {
    iconsRequested.resolve();
    await iconsReleased.promise;
    await route.fallback();
  });
  await page.setViewportSize({ width: 736, height: 360 });
  await page.goto("/settings");
  await iconsRequested.promise;

  const list = page.locator("caffold-settings-navigator > .settings-navigator-list");
  const about = list.locator('button[data-settings-section="about"]');
  const aboutIcon = about.locator(".settings-navigator-item-icon");
  await about.focus();
  const listBeforeIcons = await list.elementHandle();
  const bottom = await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  });
  expect(bottom).toBeGreaterThan(0);
  await expect(aboutIcon).toHaveCount(0);

  iconsReleased.resolve();
  await expect(aboutIcon).toBeAttached();
  expect(await list.evaluate(
    (element, earlier) => element === earlier,
    listBeforeIcons,
  )).toBe(true);
  expect(await list.evaluate((element) => element.scrollTop)).toBe(bottom);
  await expect(about).toBeFocused();
});

test("draws Settings sections at the Task list's row height and title weight, and the pane title's text size", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: activeTaskProjection([
        { taskId: "thread-row-reference", title: "Row reference", updatedMs: Date.now() },
      ]),
    })
  );

  for (const interfaceScalePercent of [100, 120]) {
    await page.goto("/");
    const settingsModule = await importPageModule(page, "/assets/settings.js");
    await settingsModule.evaluate((settings, value) => {
      settings.setAppearanceRangeSetting("interfaceScalePercent", value);
    }, interfaceScalePercent);
    const taskRow = page.locator("caffold-active-task-row .task-row");
    await expect(taskRow).toHaveCount(1);
    const taskRowHeight = await taskRow.evaluate(
      (row) => row.getBoundingClientRect().height,
    );
    const taskTitleWeight = await taskRow
      .locator(".task-row-title")
      .evaluate((title) => getComputedStyle(title).fontWeight);

    await page.goto("/settings");
    const sections = page.locator("caffold-settings-navigator-item button");
    await expect(sections.first()).toBeVisible();
    const titleSize = await page
      .locator("caffold-settings-navigator .settings-navigator-title")
      .evaluate((title) => getComputedStyle(title).fontSize);
    const drawn = await sections.evaluateAll((buttons) =>
      buttons.map((button) => {
        const label = button.querySelector(".settings-navigator-item-label");
        return {
          section: button.dataset.settingsSection,
          height: button.getBoundingClientRect().height,
          fontSize: getComputedStyle(label).fontSize,
          fontWeight: getComputedStyle(label).fontWeight,
          clipped: label.scrollWidth > label.clientWidth,
        };
      })
    );
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn).toEqual(
      drawn.map(({ section }) => ({
        section,
        height: taskRowHeight,
        fontSize: titleSize,
        fontWeight: taskTitleWeight,
        clipped: false,
      })),
    );
  }
});

test("groups Settings sections under names lettered like the Task list's Archived heading", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: activeTaskProjection([
        { taskId: "thread-active-reference", title: "Active reference", updatedMs: Date.now() },
      ]),
    })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        tasks: [
          archivedListTask({
            taskId: "thread-archived-reference",
            title: "Archived reference",
            updatedMs: Date.now(),
          }),
        ],
        nextCursor: null,
      },
    })
  );

  await page.goto("/");
  const archived = page.locator("caffold-archived-task-list .task-list-section-header > h2");
  await expect(archived).toHaveText("Archived");
  const archivedLettering = await archived.evaluate((heading) => {
    const style = getComputedStyle(heading);
    return {
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      letterSpacing: style.letterSpacing,
      textTransform: style.textTransform,
      color: style.color,
    };
  });

  await page.goto("/settings");
  const navigator = page.locator("caffold-settings-navigator");
  await expect(navigator.locator('button[data-settings-section="about"]')).toBeVisible();
  const groups = await navigator.evaluate((element) =>
    [...element.shadowRoot.querySelectorAll(".settings-navigator-group")].map((group) => {
      const name = group.querySelector(".settings-navigator-group-label");
      const buttons = [...group.querySelectorAll("caffold-settings-navigator-item")].map(
        (item) => item.shadowRoot.querySelector("button"),
      );
      const mark = buttons[0].querySelector(
        ".settings-navigator-item-icon-slot, .settings-navigator-item-brand",
      );
      const style = name && getComputedStyle(name);
      return {
        name: name?.textContent ?? null,
        sections: buttons.map((button) => button.dataset.settingsSection),
        lettering: style && {
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          letterSpacing: style.letterSpacing,
          textTransform: style.textTransform,
          color: style.color,
        },
        nameStartsAtMark: name
          ? Math.abs(
            name.getBoundingClientRect().left + Number.parseFloat(style.paddingLeft)
              - mark.getBoundingClientRect().left,
          ) < 0.5
          : null,
        clipped: name ? name.scrollWidth > name.clientWidth : null,
      };
    })
  );
  const named = (name, sections) => ({
    name,
    sections,
    lettering: archivedLettering,
    nameStartsAtMark: true,
    clipped: false,
  });
  expect(groups).toEqual([
    named("Interface", ["appearance", "display-language", "fonts", "keyboard", "voice"]),
    named("Code", ["files", "language-servers"]),
    named("Server", ["name-and-icon", "remote-access", "notifications"]),
    named("Agent Tools", ["decision-model", "browser-use"]),
    named("Agents", ["codex", "claude", "grok", "antigravity", "copilot", "muse"]),
    { name: null, sections: ["about"], lettering: null, nameStartsAtMark: null, clipped: null },
  ]);
});

test("draws no Settings page text larger than the page's description", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}) => {
  await page.goto("/settings");
  const sections = await page
    .locator("caffold-settings-navigator-item button")
    .evaluateAll((buttons) => buttons.map((button) => button.dataset.settingsSection));
  expect(sections.length).toBeGreaterThan(0);

  const back = page.getByRole("button", { name: "Back to settings" });
  for (const section of sections) {
    if (await back.isVisible()) await back.click();
    await page.locator(`button[data-settings-section="${section}"]`).click();
    const settingsPage = page.locator(`caffold-settings-${section}-page`);
    const description = settingsPage.locator("header p").first();
    await expect(description).toBeVisible();
    const descriptionSize = await description.evaluate(
      (element) => getComputedStyle(element).fontSize,
    );

    const larger = await settingsPage.evaluate((host, limit) => {
      const found = [];
      const visit = (root) => {
        for (const element of root.querySelectorAll("*")) {
          // The Files preview draws its tree at the tree's own text size.
          if (element.shadowRoot && element.localName !== "caffold-file-tree") visit(element.shadowRoot);
          // Appearance previews draw Conversation and Code text at their own sizes.
          if (element.closest(".settings-conversation-preview, .settings-code-preview")) {
            continue;
          }
          const box = element.getBoundingClientRect();
          const drawsText =
            ["INPUT", "SELECT", "TEXTAREA"].includes(element.tagName) ||
            [...element.childNodes].some(
              (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
            );
          const size = getComputedStyle(element).fontSize;
          if (drawsText && box.width > 0 && parseFloat(size) > parseFloat(limit)) {
            found.push(`${element.localName}.${element.getAttribute("class") ?? ""} ${size}`);
          }
        }
      };
      visit(host.shadowRoot);
      return found;
    }, descriptionSize);
    expect({ section, larger }).toEqual({ section, larger: [] });
  }
});

test("stands every Settings page's first section and each next one 2rem apart", { tag: ["@desktop", "@phone"] }, async ({
  page,
}) => {
  // Appearance's rows and Name & Icon's fields are one section's items, so only
  // the first stands a section gap below the header; About's actions stay on
  // the section above them.
  const oneSection = new Set(["appearance", "name-and-icon"]);
  // Remote Access draws its second section only once private access is ready.
  await page.route(/\/api\/tailscale\/status(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        state: "ready",
        reasonCode: "readyReason",
        diagnosticMessage: "ready diagnostic from the Caffold server.",
        tailnetUrl: "https://caffold-review-host.long-tailnet-name.ts.net/",
        canManage: true,
      },
    })
  );
  await page.goto("/settings");
  const sections = await page
    .locator("caffold-settings-navigator-item button")
    .evaluateAll((buttons) => buttons.map((button) => button.dataset.settingsSection));
  expect(sections.length).toBeGreaterThan(0);

  const back = page.getByRole("button", { name: "Back to settings" });
  for (const section of sections) {
    if (await back.isVisible()) await back.click();
    await page.locator(`button[data-settings-section="${section}"]`).click();
    const settingsPage = page.locator(`caffold-settings-${section}-page`);
    await expect(settingsPage.locator("header p").first()).toBeVisible();

    const blocks = await settingsPage.evaluate((host) => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      const header = host.shadowRoot.querySelector("header");
      const drawn = [];
      let above = header.getBoundingClientRect().bottom;
      for (let block = header.nextElementSibling; block; block = block.nextElementSibling) {
        const box = block.getBoundingClientRect();
        if (box.height === 0) continue;
        drawn.push({
          block: [block.localName, ...block.classList].join("."),
          rem: Math.round(((box.top - above) / rem) * 100) / 100,
        });
        above = box.bottom;
      }
      return drawn;
    });
    expect(blocks.length).toBeGreaterThan(0);
    const measured = oneSection.has(section) ? blocks.slice(0, 1) : blocks;
    expect({ section, measured }).toEqual({
      section,
      measured: measured.map(({ block }) => ({
        block,
        rem: block === "footer.settings-about-actions" ? 0 : 2,
      })),
    });
  }
});

test("About's meerkat stands on the heading's border, facing the description centered on it", { tag: ["@desktop", "@phone"] }, async ({ page }, testInfo) => {
  await page.goto("/settings/about");
  const heading = page.locator("caffold-settings-about-page .settings-about-heading");
  const description = heading.locator("p");
  const layout = () => heading.evaluate((header) => {
    const mark = header.querySelector("caffold-server-mark").getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(header.querySelector("p"));
    const text = range.getBoundingClientRect();
    const line = header.getBoundingClientRect().bottom -
      Number.parseFloat(getComputedStyle(header).borderBottomWidth);
    const scale = getComputedStyle(header.querySelector("caffold-server-mark")).scale;
    return {
      markToLine: line - mark.bottom,
      centers: [(text.top + text.bottom) / 2, (mark.top + mark.bottom) / 2],
      inside: text.top >= mark.top && text.bottom <= mark.bottom,
      lines: Math.round(
        text.height /
          Number.parseFloat(getComputedStyle(header.querySelector("p")).lineHeight),
      ),
      facing: scale.startsWith("-1") ? -1 : 1,
      side: Math.sign((text.left + text.right) / 2 - (mark.left + mark.right) / 2),
    };
  });

  const expectLayout = async () => {
    const measured = await layout();
    expect(measured.markToLine).toBeCloseTo(0, 1);
    // Chrome gives a line's spare leading in whole pixels, so the text can sit
    // up to a pixel above its line's center.
    expect(Math.abs(measured.centers[0] - measured.centers[1])).toBeLessThanOrEqual(1);
    expect(measured.inside).toBe(true);
    expect(measured.facing).toBe(measured.side);
    return measured;
  };

  await expect(description).toHaveText("A review-first workspace for agent-assisted development.");
  // A phone wraps the English description to two lines; the meerkat holds both.
  expect((await expectLayout()).lines).toBe(testInfo.project.name === "phone" ? 2 : 1);
  await captureReviewScreenshot(page, testInfo, "about-heading-en");

  await setPageDisplayLocale(page, "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(description).toHaveText("مساحة عمل لمراجعة تطوير البرمجيات بمساعدة الوكلاء.");
  // Arabic is drawn in the system's font, so its line count differs by platform.
  await expectLayout();
  await captureReviewScreenshot(page, testInfo, "about-heading-ar");
});

test("collects MCP status only when About diagnostics are copied", { tag: "@server-steady" }, async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  let diagnosticRequests = 0;
  await page.route(/\/api\/codex\/mcp-diagnostics(?:\?|$)/, (route) => {
    diagnosticRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        available: true,
        processGeneration: 4,
        appServerVersion: "0.150.1",
        threads: [
          {
            threadId: "thread-diagnostic",
            available: true,
            servers: [
              {
                name: "caffold",
                runtimeStatus: "connected",
                authStatus: "unsupported",
                tools: { privateTool: {} },
                endpoint: "https://private.example/mcp",
              },
              {
                name: "remote-tools",
                runtimeStatus: null,
                authStatus: "oAuth",
              },
            ],
            error: null,
          },
        ],
        error: null,
      }),
    });
  });

  await page.goto("/settings/about");
  expect(diagnosticRequests).toBe(0);
  const about = page.locator("caffold-settings-about-page");
  const copy = about.getByRole("button", { name: "Copy diagnostics" });
  await copy.click();
  await expect(about.locator("[data-about-copy-status]")).toHaveText("Copied");
  expect(diagnosticRequests).toBe(1);
  await expect(copy).toBeEnabled();

  const diagnostics = await page.evaluate(() => navigator.clipboard.readText());
  expect(diagnostics).toContain("Codex app-server: 0.150.1");
  expect(diagnostics).toContain("Codex runtime generation: 4");
  expect(diagnostics).toContain("Codex MCP diagnostics: available");
  expect(diagnostics).toContain(
    'Codex MCP thread "thread-diagnostic", server "caffold": runtime=connected; auth=unsupported',
  );
  expect(diagnostics).toContain(
    'Codex MCP thread "thread-diagnostic", server "remote-tools": runtime=unavailable; auth=oAuth',
  );
  expect(diagnostics).not.toContain("privateTool");
  expect(diagnostics).not.toContain("private.example");
});

test("copies the base About diagnostics when MCP collection is unavailable", { tag: "@server-steady" }, async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.route(/\/api\/codex\/mcp-diagnostics(?:\?|$)/, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "codex_mcp_diagnostics_unavailable",
          message: "Codex runtime unavailable.",
        },
      }),
    })
  );

  await page.goto("/settings/about");
  const about = page.locator("caffold-settings-about-page");
  const copy = about.getByRole("button", { name: "Copy diagnostics" });
  await copy.click();
  await expect(about.locator("[data-about-copy-status]")).toHaveText("Copied");
  await expect(copy).toBeEnabled();

  const diagnostics = await page.evaluate(() => navigator.clipboard.readText());
  expect(diagnostics).toContain("Caffold ");
  expect(diagnostics).toContain("UI build: ");
  expect(diagnostics).toContain(
    'Codex MCP diagnostics: unavailable ("Codex runtime unavailable.")',
  );
});

test("keeps CLI reference separate from the running App-server", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  const status = mockCodexStatus();
  status.readiness = {
    ...status.readiness,
    minimumSupportedVersion: "0.155.1",
    detectedExecutable: { version: "0.162.1", path: "/Users/example/very-long-cli-installation-directory/with spaces/bin/codex" },
    managedExecutable: { version: "0.166.0", path: "/Users/example/.codex/packages/app-server-daemon/current/bin/codex" },
    runningAppServerVersion: "0.166.0",
  };
  await serveCodexStatus(page, () => status);
  await serveCodexUpdates(page, () => mockCodexUpdates({ installedVersion: "0.166.0", runningVersion: "0.166.0", latestVersion: "0.166.0" }));

  await page.goto("/settings/codex");
  const settings = page.locator("caffold-settings-codex-page");
  await expect(settings.locator('[data-codex-detail] [data-key="runtime-version"] dd')).toHaveText("0.166.0");
  await expect(settings.locator('[data-key="managed-version"]')).toHaveCount(0);
  await expect(settings.locator('[data-codex-cli] [data-key="cli-version"] dd')).toHaveText("0.162.1");
  await expect(settings.locator('[data-updates-summary]')).toHaveText("App-server is up to date.");
  await expect(settings.getByRole("button", { name: "Update Codex", exact: true })).toBeDisabled();

  await settings.locator('[data-codex-detail]').scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, testInfo, "settings-codex-app-server");
  const reference = settings.locator('[data-codex-cli]');
  await reference.scrollIntoViewIfNeeded();
  await expect(reference).toBeInViewport();
  expect(await reference.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await captureReviewScreenshot(page, testInfo, "settings-codex-cli-reference");
});

test("updates API reads the daemon package rather than the CLI", { tag: "@server-steady" }, async ({ request }) => {
  const response = await request.get("/api/codex/updates");
  expect(response.ok()).toBe(true);
  const report = await response.json();
  expect(report.installedVersion).toBe("0.166.0");
  expect(report.runningVersion).toBe("0.166.0");
  expect(report.installedVersion).not.toBe("0.155.1");
});

test("manually restarts a ready Codex runtime", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  let restarted = false;
  let restartRequests = 0;
  let statusRequests = 0;
  let releaseRestart;
  const restartGate = new Promise((resolve) => {
    releaseRestart = resolve;
  });
  const status = () => mockCodexStatus({
    readiness: {
      ...mockCodexStatus().readiness,
      detectedExecutable: {
        path: "/Users/example/.local/bin/codex",
        version: "0.150.1",
      },
      managedExecutable: {
        path: "/Users/example/.codex/packages/standalone/current/codex",
        version: restarted ? "0.150.1" : "0.147.0",
      },
      runningAppServerVersion: restarted ? "0.150.1" : "0.147.0",
    },
  });
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) => {
    statusRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(status()),
    });
  });
  await page.route(/\/api\/codex\/restart(?:\?|$)/, async (route) => {
    restartRequests += 1;
    expect(route.request().method()).toBe("POST");
    await restartGate;
    restarted = true;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        status: "restarted",
        managedCodexVersion: "0.150.1",
        appServerVersion: "0.150.1",
      }),
    });
  });

  await page.goto("/settings/codex");
  const settings = page.locator("caffold-settings-codex-page");
  const runtime = settings.locator(".settings-runtime-control");
  const summary = runtime.locator("[data-runtime-summary]");
  const managedVersion = settings.locator('[data-key="managed-version"] dd');
  const runtimeVersion = settings.locator('[data-key="runtime-version"] dd');
  const restart = runtime.getByRole("button", {
    name: "Restart runtime",
    exact: true,
  });
  await expect(settings).toContainText("Ready");
  await expect(runtime).toHaveAttribute("data-restart-emphasis", "neutral");
  await expect(summary).toHaveText(
    "The shared Codex runtime is ready.\nYou can restart it manually after confirmation.",
  );
  expect(await summary.evaluate((element) => getComputedStyle(element).whiteSpace))
    .toBe("pre-line");
  await expect(managedVersion).toHaveCount(0);
  await expect(runtimeVersion).toHaveText("0.147.0");
  await expect(restart).toBeEnabled();
  await runtime.scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, testInfo, "settings-codex-ready-runtime");
  expect(statusRequests).toBe(1);

  await activateActionHint(page, /Restart runtime$/);
  const dialog = formDialog(page, { name: "Restart Codex runtime?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Wait for running Tasks and tests to finish");
  await expect(dialog).toContainText("other connected Codex clients");
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await cancel.focus();
  await page.keyboard.press("f");
  const hint = actionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(hint.getByRole("button", { name: / — Cancel$/ })).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — Restart Codex$/ }),
  ).toBeVisible();
  const cancelCode = await hint.getByRole("button", {
    name: / — Cancel$/,
  }).getAttribute("data-action-hint-code");
  expect(cancelCode).toBeTruthy();
  await page.keyboard.type(cancelCode.toLowerCase());
  await expect(hint).toBeHidden();
  await expect(dialog).toBeHidden();
  await expect(restart).toBeFocused();
  expect(restartRequests).toBe(0);

  await restart.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(restart).toBeFocused();

  await restart.click();
  await dialog.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("f");
  const restartHint = actionHintDialog(page).getByRole("button", {
    name: / — Restart Codex$/,
  });
  const restartCode = await restartHint.getAttribute("data-action-hint-code");
  expect(restartCode).toBeTruthy();
  await page.keyboard.type(restartCode.toLowerCase());
  await expect(runtime.getByRole("button", { name: "Restarting" })).toBeDisabled();

  releaseRestart();
  await expect(settings).toContainText("Codex runtime restarted.");
  await expect(restart).toBeEnabled();
  await expect(managedVersion).toHaveCount(0);
  await expect(runtimeVersion).toHaveText("0.150.1");
  expect(restartRequests).toBe(1);
  expect(statusRequests).toBe(2);
});

test("shows Codex versions and explicitly restarts an outdated runtime", { tag: "@all-viewports" }, async ({
  page,
}) => {
  let restarted = false;
  let restartRequests = 0;
  let statusRequests = 0;
  let releaseRestart;
  const restartGate = new Promise((resolve) => {
    releaseRestart = resolve;
  });
  const status = () => mockCodexStatus({
    readiness: {
      state: restarted ? "ready" : "restartRequired",
      blocksTaskOperations: !restarted,
      reasonCode: restarted ? "ready" : "runtimeVersionMismatch",
      diagnosticMessage: restarted
        ? "Codex is ready for Task operations."
        : "The installed Codex version differs from the running runtime.",
      minimumSupportedVersion: "0.147.0",
      detectedExecutable: {
        path: "/Users/example/.local/bin/codex",
        version: "0.147.0",
      },
      managedExecutable: {
        path: "/Users/example/.codex/packages/standalone/current/codex",
        version: "0.147.0",
      },
      runningAppServerVersion: restarted ? "0.147.0" : "0.146.1",
    },
  });
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) => {
    statusRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(status()),
    });
  });
  await page.route(/\/api\/codex\/restart(?:\?|$)/, async (route) => {
    restartRequests += 1;
    expect(route.request().method()).toBe("POST");
    await restartGate;
    restarted = true;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        status: "restarted",
        managedCodexVersion: "0.147.0",
        appServerVersion: "0.147.0",
      }),
    });
  });

  await page.goto("/settings/codex");
  const settings = page.locator("caffold-settings-codex-page");
  await expect(settings).toContainText("CLI version");
  await expect(settings).toContainText("0.146.1");
  await expect(settings).toContainText("Restart required");
  await expect(settings.locator(".settings-runtime-control"))
    .toHaveAttribute("data-restart-emphasis", "attention");
  expect(statusRequests).toBe(1);

  await settings.getByRole("button", { name: "Restart runtime" }).click();
  const dialog = formDialog(page, { name: "Restart Codex runtime?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("other connected Codex clients");

  const dialogHost = page.locator(
    "caffold-task-workspace > caffold-codex-runtime-restart-dialog",
  );
  const dialogHostNode = await dialogHost.elementHandle();
  const scroller = settings.locator(".settings-content-scroll");
  const scrollerNode = await scroller.elementHandle();
  const scrollBefore = await scroller.evaluate((element) => {
    element.scrollTop = Math.min(40, element.scrollHeight - element.clientHeight);
    return element.scrollTop;
  });
  await settings.evaluate((element) => {
    element.snapshot = {
      ...element.snapshot,
      status: {
        ...element.snapshot.status,
        readiness: {
          ...element.snapshot.status.readiness,
          diagnosticMessage: "The canonical status was refreshed while confirmation stayed open.",
        },
      },
    };
  });
  await expect(dialog).toBeVisible();
  // The workspace draws the dialog at the top of its own root.
  expect(await dialogHostNode.evaluate((element) => (
    element.isConnected &&
    element.parentNode === element.getRootNode() &&
    element.getRootNode().host?.localName === "caffold-task-workspace"
  ))).toBe(true);
  expect(await scrollerNode.evaluate((element) => (
    element.isConnected && element.scrollTop
  ))).toBe(scrollBefore);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(restartRequests).toBe(0);

  const refresh = settings.getByRole("button", { name: "Refresh" });
  await refresh.focus();
  const refreshNode = await refresh.elementHandle();
  await settings.evaluate((element) => {
    element.snapshot = { ...element.snapshot };
  });
  expect(await refreshNode.evaluate((element) => {
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    return element.isConnected && focused === element;
  })).toBe(true);

  await settings.getByRole("button", { name: "Restart runtime" }).click();
  await dialog.getByRole("button", { name: "Restart Codex" }).click();
  await expect(settings.getByRole("button", { name: "Restarting" })).toBeDisabled();
  // A restart holds Refresh back without turning its icon.
  await expect(refresh).toBeDisabled();
  await expect(refresh.locator(".settings-button-icon"))
    .toHaveCSS("animation-name", "none");

  releaseRestart();
  await expect(settings).toContainText("Codex runtime restarted.");
  await expect(settings.locator(".settings-codex-repair")).toBeHidden();
  await expect(settings).toContainText("App-server version");
  await expect(settings.locator("[data-codex-detail]")).toContainText("0.147.0");
  expect(restartRequests).toBe(1);
  expect(statusRequests).toBe(2);
});

test("keeps Codex Settings actionable when runtime restart fails", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus()),
    }),
  );
  await page.route(/\/api\/codex\/restart(?:\?|$)/, (route) =>
    route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "agent_error",
          message: "Codex runtime could not be restarted.",
        },
      }),
    }),
  );

  await page.goto("/settings/codex");
  const settings = page.locator("caffold-settings-codex-page");
  await expect(settings.locator(".settings-runtime-control"))
    .toHaveAttribute("data-restart-emphasis", "neutral");
  await settings.getByRole("button", { name: "Restart runtime" }).click();
  await formDialog(page, { name: "Restart Codex runtime?" })
    .getByRole("button", { name: "Restart Codex" })
    .click();

  await expect(settings).toContainText("Codex runtime could not be restarted.");
  await expect(settings.getByRole("button", { name: "Restart runtime" })).toBeEnabled();
});

const CODEX_RESTARTED_BY_UPDATE =
  "The managed installation is ready and the running daemon was restarted. Active or queued work may have been interrupted.";

function codexStatusOn(version) {
  return mockCodexStatus({
    readiness: {
      ...mockCodexStatus().readiness,
      minimumSupportedVersion: "0.155.1",
      detectedExecutable: { path: "/Users/example/.local/bin/codex", version },
      managedExecutable: {
        path: "/Users/example/.codex/packages/standalone/current/bin/codex",
        version,
      },
      runningAppServerVersion: version,
    },
  });
}

async function serveCodexStatus(page, status) {
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(status()),
    }),
  );
}

async function serveCodexUpdates(page, report) {
  await page.route(/\/api\/codex\/updates(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(report()),
    }),
  );
}

test("shows the newest Codex and updates it through its own confirmation", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  let updated = false;
  let updateRequests = 0;
  let releaseUpdate;
  const updateGate = new Promise((resolve) => {
    releaseUpdate = resolve;
  });
  await serveCodexStatus(page, () => codexStatusOn(updated ? "0.156.0" : "0.155.1"));
  await serveCodexUpdates(page, () => updated
    ? mockCodexUpdates({
      installedVersion: "0.156.0",
      runningVersion: "0.156.0",
      latestVersion: "0.156.0",
    })
    : mockCodexUpdates({
      installedVersion: "0.155.1",
      runningVersion: "0.155.1",
      latestVersion: "0.156.0",
      update: "available",
    }));
  await page.route(/\/api\/codex\/update(?:\?|$)/, async (route) => {
    updateRequests += 1;
    expect(route.request().method()).toBe("POST");
    await updateGate;
    updated = true;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        status: "updated",
        installedVersion: "0.156.0",
        runningVersion: "0.156.0",
        message: CODEX_RESTARTED_BY_UPDATE,
      }),
    });
  });

  await page.goto("/settings/codex");
  const settings = page.locator("caffold-settings-codex-page");
  const updates = settings.locator(".settings-codex-updates");
  const summary = updates.locator("[data-updates-summary]");
  const update = updates.getByRole("button", { name: "Update Codex", exact: true });
  const restart = settings.locator(".settings-runtime-control")
    .getByRole("button", { name: "Restart runtime", exact: true });
  await expect(summary).toHaveText(
    "App-server 0.156.0 is available. The runtime is on 0.155.1.",
  );
  await expect(updates.locator("[data-updates-latest]")).toHaveText("0.156.0");
  await expect(updates.locator("[data-updates-automatic]")).toHaveText("Off");
  await expect(update).toBeEnabled();
  await updates.scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, testInfo, "settings-codex-update-available");

  await update.click();
  const dialog = formDialog(page, { name: "Update Codex?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[slot="description"]')).toHaveText([
    "Caffold runs the official Codex App-server updater.",
    /restarts the shared runtime .* other connected Codex clients\.$/,
    "If work must not stop, update after it finishes.",
  ]);
  await expect(page.locator(
    "caffold-task-workspace > caffold-codex-runtime-update-dialog",
  )).toHaveCount(1);
  await page.keyboard.press("f");
  const updateHint = actionHintDialog(page);
  await expect(updateHint.getByRole("button", { name: / — Cancel$/ })).toBeVisible();
  await expect(
    updateHint.getByRole("button", { name: / — Update Codex$/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(updateHint).toBeHidden();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(updateRequests).toBe(0);

  await update.click();
  await dialog.getByRole("button", { name: "Update Codex" }).click();
  await expect(updates.getByRole("button", { name: "Updating" })).toBeDisabled();
  await expect(restart).toBeDisabled();

  releaseUpdate();
  await expect(settings.locator("[data-update-message]")).toHaveText(
    `App-server updated to 0.156.0. ${CODEX_RESTARTED_BY_UPDATE}`,
  );
  await expect(summary).toHaveText("App-server is up to date.");
  await expect(update).toBeDisabled();
  await expect(restart).toBeEnabled();
  await expect(settings.locator('[data-key="runtime-version"] dd')).toHaveText("0.156.0");
  expect(updateRequests).toBe(1);
});

test("keeps Update off for a current Codex and on when the newest release is unknown", { tag: "@server-changes" }, async ({
  page,
}) => {
  let channelAnswers = true;
  await serveCodexStatus(page, () => codexStatusOn("0.155.1"));
  await serveCodexUpdates(page, () => channelAnswers
    ? mockCodexUpdates({
      installedVersion: "0.155.1",
      runningVersion: "0.155.1",
      latestVersion: "0.155.1",
    })
    : mockCodexUpdates({
      installedVersion: "0.155.1",
      runningVersion: "0.155.1",
      latestVersion: undefined,
      update: "unknown",
      problems: {
        latestVersion: "The Codex release channel answered HTTP 503 Service Unavailable.",
      },
    }));

  await page.goto("/settings/codex");
  const settings = page.locator("caffold-settings-codex-page");
  const updates = settings.locator(".settings-codex-updates");
  const update = updates.getByRole("button", { name: "Update Codex", exact: true });
  await expect(updates.locator("[data-updates-summary]")).toHaveText("App-server is up to date.");
  await expect(updates.locator("[data-updates-latest]")).toHaveText("0.155.1");
  await expect(update).toBeDisabled();

  channelAnswers = false;
  await settings.getByRole("button", { name: "Refresh" }).click();
  await expect(updates.locator("[data-updates-summary]")).toHaveText(
    "Caffold could not check for a Codex update.\nThe Codex release channel answered HTTP 503 Service Unavailable.",
  );
  await expect(updates.locator("[data-updates-latest]")).toHaveText("Unavailable");
  await expect(update).toBeEnabled();
});

test("names the installed Codex when the running version is unknown", { tag: "@server-steady" }, async ({
  page,
}) => {
  await serveCodexStatus(page, () => codexStatusOn("0.155.1"));
  await serveCodexUpdates(page, () => mockCodexUpdates({
    installedVersion: "0.155.1",
    runningVersion: undefined,
    latestVersion: "0.156.0",
    update: "available",
  }));

  await page.goto("/settings/codex");

  await expect(page.locator("caffold-settings-codex-page [data-updates-summary]")).toHaveText(
    "App-server 0.156.0 is available. App-server 0.155.1 is installed.",
  );
});

test("keeps Codex Settings usable when an update fails", { tag: "@server-steady" }, async ({
  page,
}) => {
  await serveCodexStatus(page, () => codexStatusOn("0.155.1"));
  await serveCodexUpdates(page, () => mockCodexUpdates({
    installedVersion: "0.155.1",
    runningVersion: "0.155.1",
    latestVersion: "0.156.0",
    update: "available",
  }));
  await page.route(/\/api\/codex\/update(?:\?|$)/, (route) =>
    route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "agent_error",
          message: "Codex update failed: standalone Codex updater exited with status 1",
        },
      }),
    }),
  );

  await page.goto("/settings/codex");
  const settings = page.locator("caffold-settings-codex-page");
  const update = settings.getByRole("button", { name: "Update Codex", exact: true });
  await update.click();
  await formDialog(page, { name: "Update Codex?" })
    .getByRole("button", { name: "Update Codex" })
    .click();

  await expect(settings.locator("[data-update-message]")).toHaveText(
    "Codex update failed: standalone Codex updater exited with status 1",
  );
  await expect(update).toBeEnabled();
  await expect(settings.getByRole("button", { name: "Restart runtime" })).toBeEnabled();
});

test("a Codex restart in flight holds the update back", { tag: "@server-changes" }, async ({
  page,
}) => {
  let releaseRestart;
  const restartGate = new Promise((resolve) => {
    releaseRestart = resolve;
  });
  await serveCodexStatus(page, () => codexStatusOn("0.155.1"));
  await serveCodexUpdates(page, () => mockCodexUpdates({
    installedVersion: "0.155.1",
    runningVersion: "0.155.1",
    latestVersion: "0.156.0",
    update: "available",
  }));
  await page.route(/\/api\/codex\/restart(?:\?|$)/, async (route) => {
    await restartGate;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ status: "restarted" }),
    });
  });

  await page.goto("/settings/codex");
  const settings = page.locator("caffold-settings-codex-page");
  const update = settings.getByRole("button", { name: "Update Codex", exact: true });
  await expect(update).toBeEnabled();
  await settings.getByRole("button", { name: "Restart runtime" }).click();
  await formDialog(page, { name: "Restart Codex runtime?" })
    .getByRole("button", { name: "Restart Codex" })
    .click();

  await expect(settings.getByRole("button", { name: "Restarting" })).toBeDisabled();
  await expect(update).toBeDisabled();

  releaseRestart();
  await expect(settings).toContainText("Codex runtime restarted.");
  await expect(update).toBeEnabled();
});

test("lays out Codex Updates with the same box and action as Runtime", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await serveCodexStatus(page, () => codexStatusOn("0.155.1"));
  await serveCodexUpdates(page, () => mockCodexUpdates({
    installedVersion: "0.155.1",
    runningVersion: "0.155.1",
    latestVersion: "0.156.0",
    update: "available",
  }));

  await page.goto("/settings/codex");
  const settings = page.locator("caffold-settings-codex-page");
  const runtime = settings.locator(".settings-runtime-control");
  const updates = settings.locator(".settings-codex-updates");
  const restart = runtime.getByRole("button", { name: "Restart runtime", exact: true });
  const update = updates.getByRole("button", { name: "Update Codex", exact: true });
  await expect(update).toBeEnabled();

  const [runtimeBox, updatesBox, restartBox, updateBox] = await Promise.all([
    runtime.boundingBox(),
    updates.boundingBox(),
    restart.boundingBox(),
    update.boundingBox(),
  ]);
  expect(updatesBox.x).toBeCloseTo(runtimeBox.x, 0);
  expect(updatesBox.width).toBeCloseTo(runtimeBox.width, 0);
  expect(updateBox.height).toBeCloseTo(restartBox.height, 0);
  // Wide boxes end their action at the right; narrow ones stack it under the text.
  const stacked = await runtime.evaluate(
    (element) => getComputedStyle(element).flexDirection === "column",
  );
  if (stacked) {
    expect(updateBox.x - updatesBox.x).toBeCloseTo(restartBox.x - runtimeBox.x, 0);
  } else {
    expect(updatesBox.x + updatesBox.width - (updateBox.x + updateBox.width))
      .toBeCloseTo(runtimeBox.x + runtimeBox.width - (restartBox.x + restartBox.width), 0);
  }

  const box = (element) => {
    const style = getComputedStyle(element);
    return {
      padding: style.padding,
      borderRadius: style.borderRadius,
      borderColor: style.borderTopColor,
      background: style.backgroundColor,
      direction: style.flexDirection,
    };
  };
  expect(await updates.evaluate(box)).toEqual(await runtime.evaluate(box));
  const title = (element) => {
    const style = getComputedStyle(element.querySelector("h3"));
    return { size: style.fontSize, lineHeight: style.lineHeight };
  };
  expect(await updates.evaluate(title)).toEqual(await runtime.evaluate(title));
  const overflow = await settings.locator(".settings-content-scroll")
    .evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBe(0);
});

test("shows what the Claude installation is on its Settings page", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");

  await expect(settings).toContainText("2.1.239 (Claude Code)");
  await expect(settings).toContainText("user@example.com · claude.ai");
  await expect(settings).toContainText("Max");

  await expect(settings).toContainText("Session");
  await expect(settings).toContainText("4% used");
  await expect(settings).toContainText("Weekly · Fable");
  await expect(settings).toContainText("24% used");

  await expect(settings).toContainText("Running · pid 4242");
  await expect(settings).toContainText("Sessions");
  await expect(settings).toContainText("10 min");

  await setPageDisplayLocale(page, "ja");
  const configDescription = settings.locator("p").filter({ hasText: "Claude Code のログイン情報、設定、会話を保存するフォルダーです" });
  await expect(configDescription.locator("code")).toHaveText("CLAUDE_CONFIG_DIR");
  await expect(configDescription).toContainText("空欄にすると既定のフォルダーを使います。");
});

test("a source that could not answer costs its block and no more", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.route(/\/api\/claude\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        mockClaudeStatus({
          executable: undefined,
          usage: undefined,
          runner: undefined,
          problems: {
            executable: "could not run claude",
            usage: "claude did not answer within 30 seconds",
            runner: "the runner did not answer within 30 seconds",
          },
        }),
      ),
    }),
  );

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");

  await expect(settings).toContainText("Unavailable — could not run claude", {
    timeout: 10_000,
  });
  await expect(settings).toContainText(
    "user@example.com · claude.ai",
  );
  await expect(settings).toContainText(
    "Unavailable — claude did not answer within 30 seconds",
  );
  await expect(settings).toContainText(
    "Unavailable — the runner did not answer within 30 seconds",
  );
});

// Answers Settings → Claude's config directory as the server would, holding a
// save until the test lets it through when asked to.
async function installClaudeSettings(page, { refuse = null, hold = null } = {}) {
  const state = { configDir: null, defaultConfigDir: "/Users/example/.claude" };
  const sent = [];
  await page.route(/\/api\/claude\/settings(?:\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() !== "PATCH") {
      return route.fulfill({ json: state });
    }
    const body = request.postDataJSON();
    sent.push(body);
    await hold?.promise;
    if (refuse) {
      return route.fulfill({ status: 400, json: { error: refuse } });
    }
    state.configDir = body.configDir.replace(/^~/, "/Users/example") || null;
    return route.fulfill({ json: state });
  });
  return { state, sent };
}

test("saves the config directory new Claude Tasks run under and reads the account again", { tag: "@server-changes" }, async ({
  page,
}) => {
  let release = () => {};
  const hold = { promise: new Promise((resolve) => { release = resolve; }) };
  const { sent } = await installClaudeSettings(page, { hold });
  let statusReads = 0;
  await page.route(/\/api\/claude\/status(?:\?|$)/, (route) => {
    statusReads += 1;
    const work = sent.length > 0;
    return route.fulfill({
      json: mockClaudeStatus(
        work
          ? {
              auth: {
                loggedIn: true,
                method: "claude.ai",
                email: "work@example.com",
                subscription: "team",
              },
            }
          : {},
      ),
    });
  });

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  const field = settings.getByRole("textbox", { name: "Config directory" });
  const save = settings.getByRole("button", { name: "Save", exact: true });
  const useDefault = settings.getByRole("button", { name: "Use default", exact: true });
  await expect(field).toHaveValue("");
  await expect(field).toHaveAttribute("dir", "ltr");
  await expect(field).toHaveAttribute(
    "placeholder",
    "Default · /Users/example/.claude",
  );
  await expect(save).toBeDisabled();
  await expect(useDefault).toBeHidden();
  await expect(settings).toContainText("user@example.com · claude.ai");
  const readsBeforeSave = statusReads;

  await field.fill("~/.claude-work");
  await expect(save).toBeEnabled();
  await field.press("Enter");
  await expect.poll(() => sent).toEqual([{ configDir: "~/.claude-work" }]);
  await expect(field).toBeDisabled();
  await expect(save).toBeDisabled();
  await expect(settings.locator(".settings-claude-config-dir")).toHaveAttribute(
    "aria-busy",
    "true",
  );

  release();
  await expect(field).toHaveValue("/Users/example/.claude-work");
  await expect(field).toBeEnabled();
  await expect(save).toBeDisabled();
  await expect(useDefault).toBeVisible();
  await expect(useDefault).toBeEnabled();
  await expect.poll(() => statusReads).toBeGreaterThan(readsBeforeSave);
  await expect(settings).toContainText("work@example.com · claude.ai");

  // What was typed is let go with the folder it was replacing.
  await field.fill("/Users/example/.claude-other");
  await useDefault.click();
  await expect.poll(() => sent.at(-1)).toEqual({ configDir: "" });
  await expect(field).toHaveValue("");
  await expect(useDefault).toBeHidden();
  await expect(save).toBeDisabled();
});

test("a config directory Claude is not signed in with is refused and stays as typed", { tag: "@server-steady" }, async ({
  page,
}) => {
  const message =
    "Claude Code is not signed in with this folder. Sign in from a terminal with CLAUDE_CONFIG_DIR=/Users/example/.claude-work claude, then save again.";
  await installClaudeSettings(page, {
    refuse: { code: "claude_config_dir_signed_out", message },
  });

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  const field = settings.getByRole("textbox", { name: "Config directory" });
  await expect(field).toBeEnabled();
  await field.fill("/Users/example/.claude-work");
  await settings.getByRole("button", { name: "Save", exact: true }).click();

  await expect(settings.getByRole("alert")).toHaveText(message);
  await expect(field).toHaveValue("/Users/example/.claude-work");
  await expect(field).toBeEnabled();
  await expect(settings.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});

test("lays out the Config directory field above Agent without clipping a long folder", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.route(/\/api\/claude\/settings(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        configDir:
          "/Users/example/Library/Application Support/Claude Accounts/work-account-with-a-long-name/.claude",
        defaultConfigDir: "/Users/example/.claude",
      },
    }),
  );

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  const section = settings.locator(".settings-claude-config-dir");
  const field = settings.getByRole("textbox", { name: "Config directory" });
  const save = settings.getByRole("button", { name: "Save", exact: true });
  await expect(field).toHaveValue(/work-account-with-a-long-name/);

  const headings = await settings
    .locator(".settings-content-section > section h3")
    .allTextContents();
  expect(headings.indexOf("Config directory")).toBe(headings.indexOf("Agent") - 1);
  await expect(save).toBeVisible();
  await expect(
    settings.getByRole("button", { name: "Use default", exact: true }),
  ).toBeVisible();
  const layout = await section.evaluate((element) => {
    const box = (selector) => element.querySelector(selector).getBoundingClientRect();
    const scrollport = element.closest(".settings-content-scroll");
    const save = element.querySelector('[data-action="save-config-dir"]');
    const useDefault = element.querySelector('[data-action="use-default-config-dir"]');
    return {
      overflow: scrollport.scrollWidth - scrollport.clientWidth,
      input: box("input").toJSON(),
      save: box('[data-action="save-config-dir"]').toJSON(),
      useDefault: box('[data-action="use-default-config-dir"]').toJSON(),
      labelsFit: [save, useDefault].every(
        (button) => button.scrollWidth <= button.clientWidth,
      ),
    };
  });
  expect(layout.overflow).toBeLessThanOrEqual(0);
  expect(layout.labelsFit).toBe(true);
  // Save and Use default stay together, Use default after Save.
  expect(layout.save.top).toBe(layout.useDefault.top);
  expect(layout.save.right).toBeLessThanOrEqual(layout.useDefault.left);
  if (testInfo.project.name === "phone") {
    // Too narrow for the field and both buttons: the buttons drop below it,
    // ending where the field ends.
    expect(layout.save.top).toBeGreaterThanOrEqual(layout.input.bottom);
    expect(Math.round(layout.useDefault.right)).toBe(Math.round(layout.input.right));
  } else {
    expect(layout.save.top).toBeLessThan(layout.input.bottom);
    expect(layout.input.right).toBeLessThanOrEqual(layout.save.left);
  }
  await captureReviewScreenshot(page, testInfo, "settings-claude-config-dir");
});

test("offers the Config directory field, Save, and Use default as Action Hints", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { state } = await installClaudeSettings(page);
  state.configDir = "/Users/example/.claude-work";

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  const field = settings.getByRole("textbox", { name: "Config directory" });
  await expect(field).toBeEnabled();
  await expect.poll(() => workspaceTargets(page, "settings:claude:")).toEqual(
    expect.arrayContaining([
      ["config-dir", "Focus Config directory"],
      ["use-default-config-dir", "Use the default config directory"],
    ]),
  );

  await activateActionHint(page, /Focus Config directory$/);
  await expect(field).toBeFocused();
  await page.keyboard.type("/Volumes/work/.claude");
  await page.keyboard.press("Escape");
  await expect.poll(() => workspaceTargets(page, "settings:claude:")).toContainEqual([
    "save-config-dir",
    "Save the config directory",
  ]);
});

test("shows what the Grok installation is on its Settings page", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.goto("/settings/grok");
  const settings = page.locator("caffold-settings-grok-page");

  await expect(settings).toContainText("grok 1.0.100 (a43f92cc35ed) [alpha]");
  await expect(settings).toContainText("/Users/example/.local/bin/grok");
  await expect(settings).toContainText("user@example.com · SuperGrok");
  await expect(settings).toContainText("Oidc");
  await expect(settings).toContainText("Weekly");
  await expect(settings).toContainText("8% used");
  await expect(settings).toContainText("Running · pid 36832");
  await expect(settings).toContainText("/Users/example/.grok/leader-caffold.sock");
  await expect(settings).toContainText("Connected · agent 1.0.100");
  await expect(settings).toContainText("cached_token · Grok");
  await captureReviewScreenshot(page, testInfo, "settings-grok");
});

test("a Grok source that could not answer costs its block and no more", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.route(/\/api\/grok\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        mockGrokStatus({
          executable: undefined,
          auth: { cachedSignIn: true },
          problems: {
            executable: "grok was not found on PATH, in ~/.grok/bin or in ~/.local/bin. Install the Grok CLI to use Grok.",
            auth: "Grok did not answer in time: _x.ai/auth/check_subscription",
          },
        }),
      ),
    }),
  );

  await page.goto("/settings/grok");
  const settings = page.locator("caffold-settings-grok-page");

  await expect(settings).toContainText("Unavailable — grok was not found on PATH", {
    timeout: 10_000,
  });
  await expect(settings).toContainText("Install the Grok CLI to use Grok.");
  await expect(settings).toContainText("Unavailable — Grok did not answer in time");
  await expect(settings).toContainText("8% used");
  await expect(settings).toContainText("Running · pid 36832");
  await expect(settings).toContainText("Connected · agent 1.0.100");
  await captureReviewScreenshot(page, testInfo, "settings-grok-unavailable");
});

test("shows the minimum version and detected path when the Grok CLI is too old", { tag: "@server-steady" }, async ({ page }) => {
  await page.route(/\/api\/grok\/status(?:\?|$)/, (route) =>
    route.fulfill({
      json: mockGrokStatus({
        executable: { path: "/Users/example/.local/bin/grok", version: "grok 1.0.92" },
        leader: { socketPath: "/Users/example/.grok/leader-caffold.sock", running: false, socketStale: false },
        connection: { state: "down", authMethods: [] },
        auth: { cachedSignIn: true },
        usage: undefined,
        problems: { executable: "Grok CLI 1.0.98 or newer is required (found grok 1.0.92)" },
      }),
    }),
  );

  await page.goto("/settings/grok");
  const settings = page.locator("caffold-settings-grok-page");
  await expect(settings).toContainText("Grok CLI 1.0.98 or newer is required (found grok 1.0.92)");
  await expect(settings).toContainText("/Users/example/.local/bin/grok");
});

test("refreshing the Grok report reads the leader that appeared and names a build behind the installed one", { tag: "@server-changes" }, async ({
  page,
}) => {
  let reports = 0;
  let releaseSecondReport;
  const secondReportHeld = new Promise((resolve) => {
    releaseSecondReport = resolve;
  });
  await page.route(/\/api\/grok\/status(?:\?|$)/, async (route) => {
    const report = ++reports;
    if (report > 1) {
      await secondReportHeld;
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        report === 1
          ? mockGrokStatus({
            leader: { socketPath: "/Users/example/.grok/leader-caffold.sock", running: false, socketStale: false },
            connection: { state: "down", authMethods: [] },
            auth: { cachedSignIn: true },
            usage: undefined,
          })
          : mockGrokStatus({
            leader: { socketPath: "/Users/example/.grok/leader-caffold.sock", running: true, socketStale: false, pid: 36832, version: "1.0.98", protocolVersion: 1 },
          }),
      ),
    });
  });

  await page.goto("/settings/grok");
  const settings = page.locator("caffold-settings-grok-page");
  await expect(settings).toContainText("Not running — starts with the first Grok Task");
  await expect(settings).toContainText("Not connected — connects with the first Grok Task");
  await expect(settings).toContainText("Cached sign-in present — verified once Caffold is connected");
  await expect(settings).toContainText("Reported once Caffold is connected");

  const refresh = settings.getByRole("button", { name: "Refresh" });
  const refreshIcon = refresh.locator(".settings-button-icon");
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(refreshIcon).toHaveCSS("animation-name", "caffold-busy-spin");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(refreshIcon).toHaveCSS("animation-name", "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  releaseSecondReport();
  await expect(settings).toContainText("Running · pid 36832");
  await expect(settings).toContainText("1.0.98 — differs from the installed 1.0.100");
  await expect(settings).toContainText("user@example.com · SuperGrok");
  await expect(settings).toContainText("8% used");
  await expect(refresh).toBeEnabled();
  await expect(refreshIcon).toHaveCSS("animation-name", "none");
  expect(reports).toBe(2);
});

test("holds the Codex rows while its first readiness check is still running", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  let releaseStatus;
  const held = new Promise((resolve) => {
    releaseStatus = resolve;
  });
  await page.route(/\/api\/codex\/status(?:\?|$)/, async (route) => {
    await held;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus()),
    });
  });

  await page.goto("/settings/codex");
  const codex = page.locator("caffold-settings-codex-page");
  const list = codex.locator("[data-codex-detail]");
  const usage = codex.locator("[data-codex-usage]");

  await expect(list.locator("[data-key='readiness'] dd")).toHaveText("Checking");
  await expect(list.locator("[data-key='connection'] dd")).toHaveText("Checking");
  await expect(list.locator("dd[data-unknown]")).toHaveCount(5);
  await expect(list.locator("dl")).toHaveAttribute("aria-busy", "true");
  await expect(usage.locator("dt")).toHaveCount(0);
  await expect(codex.locator("[data-reset-credit-count]")).toHaveText("—");
  await captureReviewScreenshot(page, testInfo, "settings-codex-first-paint");

  releaseStatus();

  await expect(list.locator("[data-key='readiness'] dd")).toHaveText("Ready");
  await expect(list.locator("dd[data-unknown]")).toHaveCount(0);
  await expect(list.locator("dl")).not.toHaveAttribute("aria-busy", "true");
  await expect(usage.locator("dt")).toHaveText([
    "5 hours",
    "1 week",
  ]);
  await expect(usage.locator("[data-key='primary'] dd")).toHaveText(
    /83% used · resets .+\d:\d{2}/,
  );
});

test("disables Codex Refresh and turns its icon while the readiness check runs", { tag: "@server-changes" }, async ({
  page,
}) => {
  let holdStatus = false;
  let releaseStatus;
  const held = new Promise((resolve) => {
    releaseStatus = resolve;
  });
  await page.route(/\/api\/codex\/status(?:\?|$)/, async (route) => {
    if (holdStatus) {
      await held;
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus()),
    });
  });

  await page.goto("/settings/codex");
  const codex = page.locator("caffold-settings-codex-page");
  const refresh = codex.getByRole("button", { name: "Refresh" });
  const refreshIcon = refresh.locator(".settings-button-icon");
  await expect(codex.locator("[data-codex-detail] [data-key='readiness'] dd"))
    .toHaveText("Ready");
  await expect(refresh).toBeEnabled();
  await expect(refreshIcon).toHaveCSS("animation-name", "none");

  holdStatus = true;
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(refreshIcon).toHaveCSS("animation-name", "caffold-busy-spin");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(refreshIcon).toHaveCSS("animation-name", "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  releaseStatus();
  await expect(refresh).toBeEnabled();
  await expect(refreshIcon).toHaveCSS("animation-name", "none");
});

test("shows every usage limit Codex reports, its single-bucket limit first", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const codexLimit = {
    limitId: "codex",
    limitName: null,
    primary: { usedPercent: 86, resetsAt: 1914709200, windowDurationMins: 10080 },
    secondary: null,
    credits: { hasCredits: true, unlimited: false, balance: "12345.98" },
  };
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus({
        rateLimits: {
          rateLimitResetCredits: { availableCount: 0, credits: [] },
          rateLimits: codexLimit,
          rateLimitsByLimitId: {
            codex_bengalfox: {
              limitId: "codex_bengalfox",
              limitName: "GPT-5.3-Codex-Spark",
              primary: { usedPercent: 0, resetsAt: 1914709200, windowDurationMins: 300 },
              secondary: { usedPercent: 12, resetsAt: 1915243200, windowDurationMins: 10080 },
            },
            codex: codexLimit,
          },
        },
      })),
    }),
  );

  await page.goto("/settings/codex");
  const usage = page.locator("caffold-settings-codex-page [data-codex-usage]");

  await expect(usage.locator("dt")).toHaveText([
    "1 week",
    "5 hours · GPT-5.3-Codex-Spark",
    "1 week · GPT-5.3-Codex-Spark",
    "Credit balance",
  ]);
  await expect(usage.locator("[data-key='credit-balance'] dd")).toHaveText("12,345");
  await expect(usage.locator("[data-key='codex:primary'] dd")).toHaveText(
    /86% used · resets .+\d:\d{2}/,
  );
  await expect(usage.locator("[data-key='codex_bengalfox:secondary'] dd")).toHaveText(
    /12% used · resets .+\d:\d{2}/,
  );
  await expect
    .poll(() =>
      usage.locator("dt, dd").evaluateAll((terms) =>
        terms
          .filter((term) => term.scrollWidth > term.clientWidth)
          .map((term) => term.textContent),
      ),
    )
    .toEqual([]);
  await usage.scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, testInfo, "settings-codex-usage-limits");
});

test("refreshes a Codex credit balance down to zero and removes an unreported balance", { tag: "@server-changes" }, async ({
  page,
}) => {
  const status = mockCodexStatus();
  status.rateLimits.rateLimits.credits = { balance: "3.8" };
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) => route.fulfill({ json: status }));

  await page.goto("/settings/codex");
  const codex = page.locator("caffold-settings-codex-page");
  const balance = codex.locator("[data-codex-usage] [data-key='credit-balance']");
  await expect(balance.locator("dd")).toHaveText("3");

  status.rateLimits.rateLimits.credits.balance = "0";
  await codex.getByRole("button", { name: "Refresh" }).click();
  await expect(balance.locator("dd")).toHaveText("0");

  status.rateLimits.rateLimits.credits.balance = null;
  await codex.getByRole("button", { name: "Refresh" }).click();
  await expect(balance).toHaveCount(0);
  await expect(codex.locator("[data-reset-credit-count]")).toHaveText("3 available");
});

test("offers each Codex control it shows as an Action Hint", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus({
        rateLimits: {
          rateLimitResetCredits: {
            availableCount: 1,
            credits: [{
              id: "RateLimitResetCredit_1",
              resetType: "codexRateLimits",
              status: "available",
              title: "Full reset for Codex primary and weekly rate-limit windows",
              grantedAt: 1790108687,
              expiresAt: 1792700687,
            }],
          },
        },
      })),
    }),
  );

  await page.goto("/settings/codex");
  const credits = page.locator("caffold-settings-codex-page .settings-codex-reset-credits");
  await expect(credits.locator("[data-reset-credit-count]")).toHaveText("1 available");
  // The page's own controls, then its Refresh action's.
  await expect.poll(() => workspaceTargets(page, "settings:codex:")).toEqual([
    ["service-status", "Open Service status in a new tab"],
    ["reset-credit:credit:RateLimitResetCredit_1", "Use this reset"],
    ["restart-runtime", "Restart runtime"],
    ["refresh", "Refresh"],
  ]);
});

test("shows reset expiration and requires confirmation before consuming a credit", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  let availableCount = 1;
  let statusReads = 0;
  const consumeRequests = [];
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) => {
    statusReads += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus({
        rateLimits: {
          rateLimitResetCredits: {
            availableCount,
            credits: availableCount ? [{
              id: "RateLimitResetCredit_1",
              resetType: "codexRateLimits",
              status: "available",
              title: "Full reset for Codex primary and weekly rate-limit windows",
              description: "Reset an eligible Codex rate-limit window. This provider description can be long enough to wrap on a narrow screen.",
              grantedAt: 1790108687,
              expiresAt: 1792700687,
            }] : [],
          },
        },
      })),
    });
  });
  await page.route(/\/api\/codex\/reset-credits\/consume(?:\?|$)/, async (route) => {
    consumeRequests.push(route.request().postDataJSON());
    availableCount = 0;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ outcome: "reset" }),
    });
  });

  await page.goto("/settings/codex");
  const credits = page.locator("caffold-settings-codex-page .settings-codex-reset-credits");
  await expect(credits.locator("[data-reset-credit-count]")).toHaveText("1 available");
  await expect(credits.locator("time")).toHaveAttribute(
    "datetime", "2026-10-22T20:24:47.000Z",
  );
  const expiryLabel = await credits.locator("time").textContent();
  expect(expiryLabel).not.toContain("2026");
  expect(expiryLabel).not.toContain("GMT");
  await expect(credits.getByText(/^Full reset for Codex/)).toBeVisible();
  await expect(credits.getByText(/^Reset an eligible Codex rate-limit window/))
    .toHaveCount(0);
  expect(await credits.evaluate((element) => element.scrollWidth > element.clientWidth))
    .toBe(false);
  await credits.scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, testInfo, "settings-codex-reset-credits");

  const use = credits.getByRole("button", { name: "Use this reset" });
  await use.evaluate((element) => { window.__resetCreditButton = element; });
  const previousReads = statusReads;
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect.poll(() => statusReads).toBeGreaterThan(previousReads);
  await expect(use).toBeEnabled();
  expect(await use.evaluate((element) => element === window.__resetCreditButton)).toBe(true);

  const dialog = page.locator("caffold-codex-reset-credit-dialog caffold-form-dialog");
  await use.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-reset-selection]")).toContainText(`expires ${expiryLabel}`);
  expect(await dialog.evaluate((element) => element.scrollWidth > element.clientWidth))
    .toBe(false);
  await captureReviewScreenshot(page, testInfo, "settings-codex-reset-confirmation");
  expect(consumeRequests).toHaveLength(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(use).toBeFocused();
  expect(consumeRequests).toHaveLength(0);

  await use.click();
  await dialog.getByRole("button", { name: "Use reset credit" }).click();
  await expect.poll(() => consumeRequests.length).toBe(1);
  expect(consumeRequests[0].creditId).toBe("RateLimitResetCredit_1");
  expect(consumeRequests[0].idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  await expect(credits.locator("[data-reset-credit-count]")).toHaveText("0 available");
  await expect(credits.getByText("No reset credits available.")).toBeVisible();
});

test("lists every reported available reset without provider descriptions", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  let consumeRequests = 0;
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus({
        rateLimits: { rateLimitResetCredits: {
          availableCount: 2,
          credits: [
            {
              id: "later",
              status: "available",
              title: "Later reset",
              description: "A provider announcement for the later reset.",
              expiresAt: 1795382687,
            },
            {
              id: "earlier",
              status: "available",
              title: "Earlier reset",
              description: "A provider announcement for the earlier reset.",
              expiresAt: 1792700687,
            },
          ],
        } },
      })),
    }),
  );
  await page.route(/\/api\/codex\/reset-credits\/consume(?:\?|$)/, (route) => {
    consumeRequests += 1;
    return route.abort();
  });

  await page.goto("/settings/codex");
  const credits = page.locator("caffold-settings-codex-page .settings-codex-reset-credits");
  await expect(credits.locator("[data-reset-credit-count]")).toHaveText("2 available");
  await expect(credits.locator(".settings-codex-reset-credit h5"))
    .toHaveText(["Earlier reset", "Later reset"]);
  await expect(credits.getByRole("button", { name: "Use this reset" })).toHaveCount(2);
  await expect(credits.getByText(/A provider announcement/)).toHaveCount(0);
  await credits.scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, testInfo, "settings-codex-multiple-reset-credits");

  await credits.getByRole("button", { name: "Use this reset" }).last().click();
  const dialog = page.locator("caffold-codex-reset-credit-dialog caffold-form-dialog");
  await expect(dialog.locator("[data-reset-selection]")).toContainText("Later reset");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(consumeRequests).toBe(0);
});

test("offers a generic reset when Codex omits individual credit details", { tag: "@server-steady" }, async ({
  page,
}) => {
  let consumeRequests = 0;
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus({
        rateLimits: {
          rateLimitResetCredits: { availableCount: 2, credits: null },
        },
      })),
    }),
  );
  await page.route(/\/api\/codex\/reset-credits\/consume(?:\?|$)/, (route) => {
    consumeRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ outcome: "noCredit" }),
    });
  });

  await page.goto("/settings/codex");
  const credits = page.locator("caffold-settings-codex-page .settings-codex-reset-credits");
  await expect(credits.locator("[data-reset-credit-count]")).toHaveText("2 available");
  await expect(credits.getByText("2 credits cannot be selected individually from Codex's details."))
    .toBeVisible();

  await credits.getByRole("button", { name: "Let Codex choose a reset" }).click();
  const dialog = page.locator("caffold-codex-reset-credit-dialog caffold-form-dialog");
  await expect(dialog.getByText("Codex will choose an available credit.", { exact: false }))
    .toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(consumeRequests).toBe(0);
});

test("retries an uncertain reset only after confirming the same request", { tag: "@server-steady" }, async ({
  page,
}) => {
  let availableCount = 1;
  const requests = [];
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus({
        rateLimits: { rateLimitResetCredits: {
          availableCount,
          credits: availableCount
            ? [{ id: "credit-1", status: "available", expiresAt: 1792700687 }]
            : [],
        } },
      })),
    }),
  );
  await page.route(/\/api\/codex\/reset-credits\/consume(?:\?|$)/, (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) return route.abort("failed");
    availableCount = 0;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ outcome: "alreadyRedeemed" }),
    });
  });

  await page.goto("/settings/codex");
  const credits = page.locator("caffold-settings-codex-page .settings-codex-reset-credits");
  const dialog = page.locator("caffold-codex-reset-credit-dialog caffold-form-dialog");
  await credits.getByRole("button", { name: "Use this reset" }).click();
  await dialog.getByRole("button", { name: "Use reset credit" }).click();
  await expect.poll(() => requests.length).toBe(1);
  await expect(credits.getByRole("button", { name: "Retry previous reset request" }))
    .toBeVisible();

  await credits.getByRole("button", { name: "Retry previous reset request" }).click();
  await expect(dialog.getByRole("heading", { name: "Retry this reset request?" }))
    .toBeVisible();
  expect(requests).toHaveLength(1);
  await dialog.getByRole("button", { name: "Retry request" }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toEqual(requests[0]);
  await expect(credits.locator("[data-reset-credit-count]")).toHaveText("0 available");
  await expect(credits.getByText("This reset request was already completed.")).toBeVisible();
});

test("hides the previous Codex balance and reset credits after a failed refresh", { tag: "@server-changes" }, async ({
  page,
}) => {
  let failStatus = false;
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill(failStatus
      ? { status: 503, contentType: "application/json", body: '{}' }
      : {
        contentType: "application/json",
        body: JSON.stringify(mockCodexStatus({
          rateLimits: {
            rateLimits: { credits: { balance: "75" } },
            rateLimitResetCredits: {
              availableCount: 1,
              credits: [{ id: "credit-1", status: "available", expiresAt: 1792700687 }],
            },
          },
        })),
      }),
  );
  await page.route(/\/api\/codex\/reset-credits\/consume(?:\?|$)/, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: '{}',
    }),
  );

  await page.goto("/settings/codex");
  const balance = page.locator("caffold-settings-codex-page [data-key='credit-balance']");
  await expect(balance.locator("dd")).toHaveText("75");
  const credits = page.locator("caffold-settings-codex-page .settings-codex-reset-credits");
  await expect(credits.locator("[data-reset-credit-count]")).toHaveText("1 available");

  failStatus = true;
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(credits.locator("[data-reset-credit-count]")).toHaveText("Unavailable");
  await expect(balance).toHaveCount(0);
  await expect(credits.getByText("Could not refresh reset credits. Try Refresh.")).toBeVisible();
  await expect(credits.getByRole("button", { name: "Use this reset" })).toHaveCount(0);
});

test("holds the Claude agent rows while its first report is still loading", { tag: "@server-changes" }, async ({
  page,
}) => {
  let releaseStatus;
  const held = new Promise((resolve) => {
    releaseStatus = resolve;
  });
  await page.route(/\/api\/claude\/status(?:\?|$)/, async (route) => {
    await held;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockClaudeStatus()),
    });
  });

  await page.goto("/settings/claude");
  const agent = page.locator("caffold-settings-claude-page [data-claude-agent]");

  await expect(agent.locator("dt")).toHaveText([
    "Version",
    "Path",
    "Account",
    "Plan",
  ]);
  await expect(agent.locator("dd[data-unknown]")).toHaveCount(4);
  await expect(agent.locator("dl")).toHaveAttribute("aria-busy", "true");

  releaseStatus();

  await expect(agent.locator("dd").first()).toHaveText("2.1.239 (Claude Code)");
  await expect(agent.locator("dt")).toHaveText([
    "Version",
    "Path",
    "Account",
    "Plan",
  ]);
  await expect(agent.locator("dd[data-unknown]")).toHaveCount(0);
  await expect(agent.locator("dl")).not.toHaveAttribute("aria-busy", "true");
});

test("rewrites only the Claude row whose value changed", { tag: "@server-changes" }, async ({
  page,
}) => {
  let pid = 4242;
  await page.route(/\/api\/claude\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        mockClaudeStatus({
          runner: {
            running: true,
            pid,
            version: "0.7.2",
            sessions: 2,
            idleTimeoutSecs: 600,
          },
        }),
      ),
    }),
  );

  await page.goto("/settings/claude");
  const claude = page.locator("caffold-settings-claude-page");
  await expect(claude).toContainText("Running · pid 4242");

  await claude.evaluate((element) => {
    window.claudeRunnerMutations = { childList: 0, attributes: 0, characterData: 0 };
    window.claudeRunnerObserver = new MutationObserver((records) => {
      for (const record of records) {
        window.claudeRunnerMutations[record.type] += 1;
      }
    });
    // The runner's rows are drawn in its detail list's own shadow root.
    window.claudeRunnerObserver.observe(
      element.shadowRoot.querySelector("caffold-settings-runtime").shadowRoot.querySelector("caffold-settings-detail-list").shadowRoot,
      { subtree: true, childList: true, attributes: true, characterData: true },
    );
  });

  pid = 5150;
  const navigation = page.locator('nav[aria-label="Settings sections"]');
  await navigation.getByRole("button", { name: "About Caffold" }).click();
  await expect(page.locator("caffold-settings-about-page")).toBeVisible();
  await navigation.getByRole("button", { name: "Claude" }).click();
  await expect(claude).toContainText("Running · pid 5150");

  expect(
    await page.evaluate(() => {
      for (const record of window.claudeRunnerObserver.takeRecords()) {
        window.claudeRunnerMutations[record.type] += 1;
      }
      return window.claudeRunnerMutations;
    }),
  ).toEqual({ childList: 0, attributes: 0, characterData: 1 });
});

test("refreshing the Claude report keeps its rows and disables Refresh until the new report lands", { tag: "@server-changes" }, async ({
  page,
}) => {
  let reports = 0;
  let releaseSecondReport;
  const secondReportHeld = new Promise((resolve) => {
    releaseSecondReport = resolve;
  });
  await page.route(/\/api\/claude\/status(?:\?|$)/, async (route) => {
    const report = ++reports;
    if (report > 1) {
      await secondReportHeld;
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        mockClaudeStatus(
          report > 1 ? { runner: { running: true, pid: 5150 } } : {},
        ),
      ),
    });
  });

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  await expect(settings).toContainText("Running · pid 4242");

  const refresh = settings.getByRole("button", { name: "Refresh" });
  const refreshIcon = refresh.locator(".settings-button-icon");
  await activateActionHint(page, /Refresh$/);
  await expect(refresh).toBeDisabled();
  await expect(refreshIcon).toHaveCSS("animation-name", "caffold-busy-spin");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(refreshIcon).toHaveCSS("animation-name", "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(settings).toContainText("Running · pid 4242");

  releaseSecondReport();
  await expect(settings).toContainText("Running · pid 5150");
  await expect(refresh).toBeEnabled();
  await expect(refreshIcon).toHaveCSS("animation-name", "none");
  expect(reports).toBe(2);
});

test("explicitly restarts the Claude runner from its Settings item", { tag: "@server-steady" }, async ({
  page,
}) => {
  let restartRequests = 0;
  let statusRequests = 0;
  await page.route(/\/api\/claude\/status(?:\?|$)/, (route) => {
    statusRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        mockClaudeStatus(
          restartRequests > 0 ? { runner: { running: true, pid: 5151 } } : {},
        ),
      ),
    });
  });
  await page.route(/\/api\/claude\/restart(?:\?|$)/, (route) => {
    restartRequests += 1;
    expect(route.request().method()).toBe("POST");
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        protocol_version: 1,
        runner_version: "0.7.2",
        pid: 5151,
        socket: "/tmp/claude-runner.sock",
        sessions: 0,
        idle_timeout_secs: 600,
      }),
    });
  });

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  const restart = settings.getByRole("button", { name: "Restart runtime" });
  await expect(settings).toContainText("Restarting stops the runner");
  await expect(settings).toContainText("Running · pid 4242");

  await revealActionTarget(page, restart);
  await activateActionHint(page, /Restart runtime$/);
  const dialog = formDialog(page, { name: "Restart Claude runtime?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("ends every running Claude turn");
  await dialog.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("f");
  const hint = actionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(hint.getByRole("button", { name: / — Cancel$/ })).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — Restart Claude$/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(restart).toBeFocused();

  await restart.click();
  await dialog.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("f");
  const restartHint = actionHintDialog(page).getByRole("button", {
    name: / — Restart Claude$/,
  });
  const restartCode = await restartHint.getAttribute("data-action-hint-code");
  expect(restartCode).toBeTruthy();
  await page.keyboard.type(restartCode.toLowerCase());

  await expect(settings).toContainText("Claude runner restarted");
  expect(restartRequests).toBe(1);
  await expect(settings).toContainText("Running · pid 5151", {
    timeout: 10_000,
  });
  expect(statusRequests).toBeGreaterThanOrEqual(2);
  await expect(settings.getByRole("button", { name: "Restart runtime" })).toBeEnabled();
});

test("keeps the Claude Settings item actionable when the restart fails", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.route(/\/api\/claude\/restart(?:\?|$)/, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "claude_runtime_unavailable",
          message: "The Claude runner went on answering after it was asked to stop.",
        },
      }),
    }),
  );

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  await settings.getByRole("button", { name: "Restart runtime" }).click();
  await formDialog(page, { name: "Restart Claude runtime?" })
    .getByRole("button", { name: "Restart Claude" })
    .click();

  await expect(settings).toContainText("went on answering");
  await expect(settings.getByRole("button", { name: "Restart runtime" })).toBeEnabled();
});

const CLAUDE_UPDATE_AVAILABLE = mockClaudeUpdates({
  installedVersion: "2.1.352",
  latestVersion: "2.1.353",
  update: "available",
});

async function serveClaudeUpdates(page, report) {
  await page.route(/\/api\/claude\/updates(?:\?|$)/, (route) =>
    route.fulfill({ json: report() }),
  );
}

test("shows the newest Claude Code and updates it through its own confirmation", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  let updated = false;
  let updateRequests = 0;
  let releaseUpdate;
  const updateGate = new Promise((resolve) => {
    releaseUpdate = resolve;
  });
  await page.route(/\/api\/claude\/status(?:\?|$)/, (route) =>
    route.fulfill({
      json: mockClaudeStatus({
        executable: {
          path: "/Users/example/.local/bin/claude",
          version: `${updated ? "2.1.353" : "2.1.352"} (Claude Code)`,
        },
      }),
    }),
  );
  await serveClaudeUpdates(page, () => updated
    ? mockClaudeUpdates({ installedVersion: "2.1.353", latestVersion: "2.1.353" })
    : CLAUDE_UPDATE_AVAILABLE);
  await page.route(/\/api\/claude\/update(?:\?|$)/, async (route) => {
    updateRequests += 1;
    expect(route.request().method()).toBe("POST");
    await updateGate;
    updated = true;
    await route.fulfill({
      json: {
        status: "updated",
        previousVersion: "2.1.352",
        installedVersion: "2.1.353",
        restarted: true,
        message: "Successfully updated from 2.1.352 to version 2.1.353",
      },
    });
  });

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  const updates = settings.locator(".settings-claude-updates");
  const summary = updates.locator("[data-updates-summary]");
  const update = updates.getByRole("button", { name: "Update Claude Code", exact: true });
  const restart = settings.getByRole("button", { name: "Restart runtime", exact: true });
  await expect(summary).toHaveText(
    "Claude Code 2.1.353 is available. Claude Code 2.1.352 is installed.",
  );
  await expect(updates.locator("[data-updates-latest]")).toHaveText("2.1.353");
  await expect(updates.locator("[data-updates-channel]")).toHaveText("latest");
  await expect(update).toBeEnabled();
  await updates.scrollIntoViewIfNeeded();
  await captureReviewScreenshot(page, testInfo, "settings-claude-update-available");

  await revealActionTarget(page, update);
  await activateActionHint(page, /Update Claude Code$/);
  const dialog = formDialog(page, { name: "Update Claude Code?" });
  await expect(dialog).toBeVisible();
  // What confirming does comes first, and waiting only as the last advice.
  await expect(dialog.locator('[slot="description"]')).toHaveText([
    /^Caffold runs Claude Code’s own updater/,
    /Caffold restarts the Claude runtime\. Running Claude turns stop right away/,
    "If work must not stop, update after it finishes.",
  ]);
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await captureReviewScreenshot(page, testInfo, "settings-claude-update-dialog");
  await page.keyboard.press("f");
  const hint = actionHintDialog(page);
  await expect(hint.getByRole("button", { name: / — Cancel$/ })).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — Update Claude Code$/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(update).toBeFocused();
  expect(updateRequests).toBe(0);

  await update.click();
  await dialog.getByRole("button", { name: "Update Claude Code" }).click();
  await expect(updates.getByRole("button", { name: "Updating" })).toBeDisabled();
  await expect(restart).toBeDisabled();

  releaseUpdate();
  await expect(settings.locator("[data-update-message]")).toHaveText(
    "Updated Claude Code from 2.1.352 to 2.1.353. The Claude runtime restarted; conversations continue on the new version as their Tasks are opened.",
  );
  await expect(summary).toHaveText("Claude Code is up to date.");
  await expect(update).toBeDisabled();
  await expect(restart).toBeEnabled();
  await expect(settings.locator('[data-claude-agent] [data-key="version"] dd'))
    .toHaveText("2.1.353 (Claude Code)");
  expect(updateRequests).toBe(1);
  await captureReviewScreenshot(page, testInfo, "settings-claude-update-result");
});

test("keeps Update off for a current Claude Code and for an installation Caffold does not update", { tag: "@server-changes" }, async ({
  page,
}) => {
  const reports = [
    mockClaudeUpdates({ installedVersion: "2.1.353", latestVersion: "2.1.353" }),
    { ...CLAUDE_UPDATE_AVAILABLE, native: false },
    mockClaudeUpdates({
      installedVersion: "2.1.353",
      latestVersion: "2.1.353",
      sessionsOnOtherVersions: 2,
      update: "available",
    }),
    mockClaudeUpdates({
      installedVersion: "2.1.353",
      latestVersion: undefined,
      update: "unknown",
      problems: {
        latestVersion: "The Claude Code release channel answered HTTP 503 Service Unavailable.",
      },
    }),
  ];
  let reads = 0;
  await serveClaudeUpdates(page, () => reports[Math.min(reads++, reports.length - 1)]);

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  const updates = settings.locator(".settings-claude-updates");
  const summary = updates.locator("[data-updates-summary]");
  const update = updates.getByRole("button", { name: "Update Claude Code", exact: true });
  const refresh = settings.getByRole("button", { name: "Refresh", exact: true });
  await expect(summary).toHaveText("Claude Code is up to date.");
  await expect(update).toBeDisabled();

  await refresh.click();
  await expect(summary).toHaveText(
    "Claude Code 2.1.353 is available. Claude Code 2.1.352 is installed. Update it with the tool you installed Claude Code with.",
  );
  await expect(update).toBeDisabled();

  await refresh.click();
  await expect(summary).toHaveText(
    "Claude Code 2.1.353 is installed while 2 open sessions run another version.",
  );
  await expect(update).toBeEnabled();

  await refresh.click();
  await expect(summary).toHaveText(
    "Caffold could not check for a Claude Code update. The Claude Code release channel answered HTTP 503 Service Unavailable.",
  );
  await expect(updates.locator("[data-updates-latest]")).toHaveText("Unavailable");
  await expect(update).toBeEnabled();
  expect(reads).toBe(4);
});

test("keeps Claude Settings usable when an update fails", { tag: "@server-steady" }, async ({
  page,
}) => {
  await serveClaudeUpdates(page, () => CLAUDE_UPDATE_AVAILABLE);
  await page.route(/\/api\/claude\/update(?:\?|$)/, (route) =>
    route.fulfill({
      status: 503,
      json: {
        error: {
          code: "claude_update_failed",
          message: "Error: Failed to fetch version from downloads.claude.ai",
        },
      },
    }),
  );

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  const update = settings.getByRole("button", { name: "Update Claude Code", exact: true });
  await update.click();
  await formDialog(page, { name: "Update Claude Code?" })
    .getByRole("button", { name: "Update Claude Code" })
    .click();

  await expect(settings.getByRole("alert").and(settings.locator("[data-update-message]")))
    .toHaveText("Error: Failed to fetch version from downloads.claude.ai");
  await expect(update).toBeEnabled();
  await expect(settings.getByRole("button", { name: "Restart runtime" })).toBeEnabled();
});

test("a Claude restart in flight holds the update back, and an update the restart", { tag: "@server-changes" }, async ({
  page,
}) => {
  let releaseRestart;
  const restartGate = new Promise((resolve) => {
    releaseRestart = resolve;
  });
  let releaseUpdate;
  const updateGate = new Promise((resolve) => {
    releaseUpdate = resolve;
  });
  await serveClaudeUpdates(page, () => CLAUDE_UPDATE_AVAILABLE);
  await page.route(/\/api\/claude\/restart(?:\?|$)/, async (route) => {
    await restartGate;
    await route.fulfill({ json: { pid: 5151 } });
  });
  await page.route(/\/api\/claude\/update(?:\?|$)/, async (route) => {
    await updateGate;
    await route.fulfill({
      json: {
        status: "noUpdate",
        previousVersion: "2.1.352",
        installedVersion: "2.1.352",
        restarted: false,
        message: "Claude Code is up to date (2.1.352)",
      },
    });
  });

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  const update = settings.getByRole("button", { name: "Update Claude Code", exact: true });
  const restart = settings.getByRole("button", { name: "Restart runtime", exact: true });
  await expect(update).toBeEnabled();
  await restart.click();
  await formDialog(page, { name: "Restart Claude runtime?" })
    .getByRole("button", { name: "Restart Claude" })
    .click();
  await expect(settings.getByRole("button", { name: "Restarting" })).toBeDisabled();
  await expect(update).toBeDisabled();

  releaseRestart();
  await expect(settings).toContainText("Claude runner restarted");
  await expect(update).toBeEnabled();

  await update.click();
  await formDialog(page, { name: "Update Claude Code?" })
    .getByRole("button", { name: "Update Claude Code" })
    .click();
  await expect(settings.getByRole("button", { name: "Updating" })).toBeDisabled();
  await expect(restart).toBeDisabled();

  releaseUpdate();
  await expect(settings.locator("[data-update-message]"))
    .toHaveText("Claude Code is up to date (2.1.352)");
  await expect(restart).toBeEnabled();
});

test("lays out Claude Updates with the same box and action as Runtime", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await serveClaudeUpdates(page, () => CLAUDE_UPDATE_AVAILABLE);

  await page.goto("/settings/claude");
  const settings = page.locator("caffold-settings-claude-page");
  const runtime = settings.locator(".settings-runtime-control");
  const updates = settings.locator(".settings-claude-updates");
  const restart = runtime.getByRole("button", { name: "Restart runtime", exact: true });
  const update = updates.getByRole("button", { name: "Update Claude Code", exact: true });
  await expect(update).toBeEnabled();
  await expect(updates.locator("[data-updates-latest]")).toHaveText("2.1.353");

  const order = await settings.evaluate((page) => {
    const titles = [...page.shadowRoot.querySelectorAll("h3")].map((title) => title.id);
    return titles.filter((id) => /agent|updates/.test(id));
  });
  expect(order).toEqual(["settings-claude-agent-title", "settings-claude-updates-title"]);
  const runtimeBelow = await updates.evaluate((element) => {
    const runtime = element.getRootNode().querySelector("caffold-settings-runtime");
    return Boolean(element.compareDocumentPosition(runtime) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(runtimeBelow).toBe(true);

  const [runtimeBox, updatesBox, restartBox, updateBox] = await Promise.all([
    runtime.boundingBox(),
    updates.boundingBox(),
    restart.boundingBox(),
    update.boundingBox(),
  ]);
  expect(updatesBox.x).toBeCloseTo(runtimeBox.x, 0);
  expect(updatesBox.width).toBeCloseTo(runtimeBox.width, 0);
  expect(updateBox.height).toBeCloseTo(restartBox.height, 0);
  // Wide boxes end their action at the right; narrow ones wrap it under the text.
  const wrapped = (element) => {
    const [text, action] = element.children;
    return action.getBoundingClientRect().top >= text.getBoundingClientRect().bottom;
  };
  const restartWrapped = await runtime.evaluate(wrapped);
  expect(await updates.evaluate(wrapped)).toBe(restartWrapped);
  if (restartWrapped) {
    expect(updateBox.x - updatesBox.x).toBeCloseTo(restartBox.x - runtimeBox.x, 0);
  } else {
    expect(updatesBox.x + updatesBox.width - (updateBox.x + updateBox.width))
      .toBeCloseTo(runtimeBox.x + runtimeBox.width - (restartBox.x + restartBox.width), 0);
  }

  const box = (element) => {
    const style = getComputedStyle(element);
    return {
      padding: style.padding,
      borderRadius: style.borderRadius,
      borderColor: style.borderTopColor,
      background: style.backgroundColor,
      direction: style.flexDirection,
      wrap: style.flexWrap,
      gap: style.gap,
    };
  };
  expect(await updates.evaluate(box)).toEqual(await runtime.evaluate(box));
  const title = (element) => {
    const style = getComputedStyle(element.querySelector("h3"));
    return { size: style.fontSize, lineHeight: style.lineHeight };
  };
  expect(await updates.evaluate(title)).toEqual(await runtime.evaluate(title));
  const overflow = await settings.locator(".settings-content-scroll")
    .evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBe(0);
});

test("shows the Grok brand mark and tints it with the theme", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/appearance");

  const grokMark = page.locator(
    'caffold-settings-navigator button[data-settings-section="grok"] img',
  );

  await expect(grokMark).toHaveAttribute("src", "/assets/brand/grok-template.png");
  await expect
    .poll(() => grokMark.evaluate((image) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expect(grokMark).toHaveCSS("filter", "none");

  await page
    .locator("caffold-settings-appearance-page")
    .getByRole("radio", { name: "Dark" })
    .check();

  await expect(grokMark).toHaveCSS("filter", "invert(1)");
});

test("shows the Claude brand mark and tints it with the theme", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/appearance");

  const claudeMark = page.locator(
    'caffold-settings-navigator button[data-settings-section="claude"] img',
  );

  await expect(claudeMark).toHaveAttribute(
    "src",
    "/assets/brand/claude-template.png",
  );
  await expect
    .poll(() => claudeMark.evaluate((image) => image.naturalWidth))
    .toBeGreaterThan(0);
  await expect(claudeMark).toHaveCSS("filter", "none");

  await page
    .locator("caffold-settings-appearance-page")
    .getByRole("radio", { name: "Dark" })
    .check();

  // The mark is published in one color, so Dark tints it in place instead of
  // switching to a second file.
  await expect(claudeMark).toHaveCSS("filter", "invert(1)");
});

test("enables, lists, removes, and explicitly revokes notification installations", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installPushBrowserMock(page);
  let currentClientId = "";
  let currentState = "unknown";
  let installations = [
    {
      clientId: "00000000-0000-4000-8000-000000000099",
      installationLabel: "Firefox 141 on Linux · workstation",
      createdAtMs: 1_750_000_000_000,
      updatedAtMs: 1_750_000_100_000,
    },
    {
      clientId: "00000000-0000-4000-8000-000000000098",
      installationLabel: "Safari 18 on iOS · phone",
      createdAtMs: 1_750_000_000_000,
      updatedAtMs: 1_750_000_100_000,
    },
  ];
  let upserts = 0;
  const removals = [];
  await page.route(/\/api\/push\/(?:config|installations)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/push/config") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ publicKey: "BEl6Q2FmZm9sZC10ZXN0LWtleQ" }),
      });
    }
    if (request.method() === "GET") {
      currentClientId = url.searchParams.get("clientId");
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ currentState, installations }),
      });
    }
    const clientId = decodeURIComponent(url.pathname.split("/").at(-1));
    if (request.method() === "PUT") {
      upserts += 1;
      const body = request.postDataJSON();
      expect(body.endpoint).toBe("https://push.example.test/current");
      expect(body.keys).toEqual({ p256dh: "browser-public", auth: "browser-auth" });
      const summary = {
        clientId,
        installationLabel: body.installationLabel,
        createdAtMs: 1_750_000_200_000,
        updatedAtMs: 1_750_000_200_000,
      };
      currentState = "subscribed";
      installations = [
        summary,
        ...installations.filter((item) => item.clientId !== clientId),
      ];
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(summary),
      });
    }
    expect(request.method()).toBe("DELETE");
    removals.push(clientId);
    installations = installations.filter((item) => item.clientId !== clientId);
    if (clientId === currentClientId) {
      currentState = "revoked";
    }
    return route.fulfill({ status: 204 });
  });

  await page.goto("/settings/notifications");
  const settings = page.locator("caffold-settings-notifications-page");
  await expect(settings).toContainText("Disabled");
  await expect(settings).toContainText("Firefox 141 on Linux");
  await expect(settings.getByText("2 browsers", { exact: true })).toBeVisible();
  await expect(settings).not.toContainText("Best-effort delivery");
  expect(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await captureReviewScreenshot(page, testInfo, "settings-notifications-disabled");

  const firefox = settings.locator(".settings-installation-list article", {
    hasText: "Firefox 141 on Linux",
  });
  await activateActionHint(page, /Remove Firefox 141 on Linux/);
  await expect(firefox).toHaveCount(0);
  await expect(settings.getByText("1 browser", { exact: true })).toBeVisible();

  const safari = settings.locator(".settings-installation-list article", {
    hasText: "Safari 18 on iOS",
  });
  await safari.getByRole("button", { name: "Remove" }).click();
  await expect(safari).toHaveCount(0);
  await expect(settings.getByText("0 browsers", { exact: true })).toBeVisible();

  await revealActionTarget(
    page,
    settings.getByRole("button", { name: "Enable" }),
  );
  await activateActionHint(page, /Enable$/);
  await expect(settings).toContainText("Subscribed");
  await expect(settings).toContainText(
    "This browser will receive notifications for terminal task turns.",
  );
  await expect(settings).not.toContainText("best-effort notifications");
  await expect(settings).toContainText("This browser");
  await expect(settings.getByText("1 browser", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__pushMock.permissionCalls)).toBe(1);
  expect(upserts).toBe(1);
  await captureReviewScreenshot(page, testInfo, "settings-notifications-subscribed");

  await revealActionTarget(
    page,
    settings.getByRole("button", { name: "Disable" }),
  );
  await activateActionHint(page, /Disable$/);
  await expect(settings).toContainText("Disabled");
  await expect(settings).toContainText("No browsers are currently subscribed.");
  await expect.poll(() => page.evaluate(() => window.__pushMock.unsubscribeCalls)).toBe(1);
  expect(removals).toEqual([
    "00000000-0000-4000-8000-000000000099",
    "00000000-0000-4000-8000-000000000098",
    currentClientId,
  ]);

  await page.goto("/settings/appearance");
  await page.goto("/settings/notifications");
  await expect(settings).toContainText("Disabled");
  expect(upserts).toBe(1);
});

test("honors a remote revocation tombstone without silently re-registering", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installPushBrowserMock(page, {
    permission: "granted",
    initialSubscription: true,
  });
  let upserts = 0;
  await page.route(/\/api\/push\/installations/, async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ currentState: "revoked", installations: [] }),
      });
    }
    if (route.request().method() === "PUT") {
      upserts += 1;
    }
    return route.fulfill({ status: 204 });
  });

  await page.goto("/settings/notifications");
  const settings = page.locator("caffold-settings-notifications-page");
  await expect(settings).toContainText("Disabled");
  await expect.poll(() => page.evaluate(() => window.__pushMock.unsubscribeCalls)).toBe(1);
  expect(upserts).toBe(0);
  expect(await page.evaluate(() => window.__pushMock.subscribeCalls)).toBe(0);
});

test("explains missing app-server capabilities in Codex Settings", { tag: "@server-steady" }, async ({
  context,
  page,
}) => {
  await context.route("https://learn.chatgpt.com/docs/cli", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Official Codex CLI guide</title>",
    }),
  );
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus({
        readiness: {
          ...mockCodexStatus().readiness,
          state: "unsupportedInstall",
          blocksTaskOperations: true,
          reasonCode: "appServerCommandsUnavailable",
          diagnosticMessage: "The required app-server daemon command is unavailable.",
          managedExecutable: null,
          runningAppServerVersion: null,
        },
      })),
    }),
  );

  await page.goto("/settings/codex");

  const settings = page.locator("caffold-settings-codex-page");
  await expect(settings.locator(".settings-codex-repair")).toContainText(
    "lacks the app-server daemon commands Caffold uses",
  );
  await expect(settings).toContainText("appServerCommandsUnavailable");
  await expect(settings.getByRole("button", { name: "Refresh" })).toBeEnabled();
  const guide = settings.getByRole("link", {
    name: "Official Codex CLI guide",
  });
  await revealActionTarget(page, guide);
  const popupPromise = page.waitForEvent("popup");
  await activateActionHint(
    page,
    /Open Official Codex CLI guide in a new tab$/,
  );
  const popup = await popupPromise;
  await expect(popup).toHaveURL(
    "https://learn.chatgpt.com/docs/cli",
  );
  await popup.close();
});

test("copies the official install command from Codex Settings", { tag: "@server-steady" }, async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await serveCodexStatus(page, () => mockCodexStatus({
    readiness: {
      ...mockCodexStatus().readiness,
      state: "updateRequired",
      blocksTaskOperations: true,
      reasonCode: "versionBelowMinimum",
      diagnosticMessage: "Codex 0.146.0 is below the minimum supported version.",
    },
  }));

  await page.goto("/settings/codex");

  const command = page.locator("caffold-settings-codex-page .settings-codex-command");
  await expect(command).toContainText(
    "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
  );
  await revealActionTarget(
    page,
    command.getByRole("button", { name: "Copy command" }),
  );
  await activateActionHint(page, /Copy command$/);
  await expect(command.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(
    "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
  );
});

test("returns from Settings to the canonical Tasks home", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection()),
    }),
  );

  await page.goto("/settings");
  const settingsWorkspace = page.locator("caffold-settings-workspace");
  if (testInfo.project.name === "phone") {
    await expect(settingsWorkspace).toBeHidden();
  } else {
    await expect(settingsWorkspace).toBeVisible();
  }
  await expect(page.locator("caffold-settings-navigator")).toBeVisible();

  await page
    .locator('.task-workspace-navigation [data-workspace-mode="tasks"]')
    .click();

  await expect(page).toHaveURL("/");
  const tasksPage = page.locator("caffold-tasks-page");
  await expect(tasksPage).toHaveAttribute("data-tasks-view", "home");
  await expect(tasksPage.locator(".task-new-form")).toBeVisible();
});

// One test per route, so each page load has a time budget of its own.
for (const [path, title, pageSelector] of [
  ["/settings/appearance", "Appearance", "caffold-settings-appearance-page"],
  ["/settings/display-language", "Display language", "caffold-settings-display-language-page"],
  ["/settings/fonts", "Fonts", "caffold-settings-fonts-page"],
  ["/settings/keyboard", "Keyboard", "caffold-settings-keyboard-page"],
  ["/settings/files", "Files", "caffold-settings-files-page"],
  ["/settings/language-servers", "Language Servers", "caffold-settings-language-servers-page"],
  ["/settings/notifications", "Notifications", "caffold-settings-notifications-page"],
  ["/settings/name-and-icon", "Name & Icon", "caffold-settings-name-and-icon-page"],
  ["/settings/remote-access", "Remote Access", "caffold-settings-remote-access-page"],
  ["/settings/voice", "Voice Input", "caffold-settings-voice-page"],
  ["/settings/codex", "Codex", "caffold-settings-codex-page"],
  ["/settings/about", "About Caffold", "caffold-settings-about-page"],
]) {
  test(`gives ${path} one page title and landmark hierarchy`, { tag: "@server-steady" }, async ({
    page,
  }) => {
    await page.goto(path);

    await expect(page.locator(pageSelector)).toBeVisible();
    await expect(page.locator("main")).toHaveCount(1);
    await expect(page.locator("main main")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(
      page.getByRole("heading", { level: 1, name: title }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: title, exact: true }),
    ).toBeVisible();
    await expect(
      page.locator('nav[aria-label="Settings sections"]'),
    ).toHaveCount(1);
  });
}

test("shapes Codex, Claude, and Grok Refresh like the Appearance Reset all action", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("caffold:settings", JSON.stringify({ conversationTextPx: 15 })),
  );
  await page.goto("/settings/appearance");
  const resetAll = page.locator("caffold-settings-appearance-page .settings-reset-all");
  await expect(resetAll.locator(".settings-button-icon")).toBeVisible();
  await expect(resetAll).toBeEnabled();
  const reference = await pageActionShape(resetAll);

  for (const section of ["codex", "claude", "grok"]) {
    await page.goto(`/settings/${section}`);
    const refresh = page
      .locator(`caffold-settings-${section}-page`)
      .getByRole("button", { name: "Refresh" });
    await expect(refresh.locator(".settings-button-icon")).toBeVisible();
    await expect(refresh).toBeEnabled();
    expect(await pageActionShape(refresh), section).toEqual(reference);
  }
});

test("puts Usage first on the Codex, Claude, and Grok Settings pages", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const pages = [
    ["codex", ["Usage", "Agent", "Runtime", "Updates", "CLI and diagnostics", "Diagnostic"]],
    ["claude", ["Usage", "Config directory", "Agent", "Updates", "Runtime"]],
    ["grok", ["Usage", "Agent", "Account", "Leader", "Connection"]],
  ];
  const shapes = [];
  for (const [name, headings] of pages) {
    await page.goto(`/settings/${name}`);
    const settings = page.locator(`caffold-settings-${name}-page`);
    await expect(settings.getByRole("heading", { level: 3 })).toHaveText(headings);
    await expect(settings.locator("dl[aria-busy]")).toHaveCount(0);
    await expect(
      settings.getByRole("heading", { level: 3, name: "Usage", exact: true }),
    ).toBeInViewport();
    const layout = await settings
      .locator(".settings-content-section")
      .evaluate(headedSectionLayout);
    expect(layout.first, name).toBe("Usage");
    for (const { heading, ...shape } of layout.sections) {
      shapes.push([`${name} ${heading}`, shape]);
    }
    await captureReviewScreenshot(page, testInfo, `settings-${name}-usage-first`);
  }

  const [, reference] = shapes[0];
  expect(reference).toMatchObject({ headingInset: 0, listGap: 0 });
  for (const [label, shape] of shapes) {
    expect(shape, label).toEqual(reference);
  }
});

test("keeps Service status with the page description", { tag: "@all-viewports" }, async ({
  context,
  page,
}) => {
  const pages = [
    ["claude", "https://status.claude.com"],
    ["codex", "https://status.openai.com"],
    ["grok", "https://status.x.ai"],
    ["antigravity", "https://aistudio.google.com/status"],
    ["copilot", "https://www.githubstatus.com/"],
  ];
  for (const [, url] of pages) {
    await context.route(url, (route) => route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Service status</title>",
    }));
  }

  for (const [name, url] of pages) {
    await page.goto(`/settings/${name}`);
    const settings = page.locator(`caffold-settings-${name}-page`);
    const link = settings.getByRole("link", { name: "Service status", exact: true });
    await expect(link).toHaveAttribute("href", url);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noreferrer");

    await page.mouse.move(0, 0);
    await link.evaluate((element) => element.blur());
    const resting = await focusLook(link);
    await link.hover();
    const hovered = await focusLook(link);
    await page.mouse.move(0, 0);
    await page.keyboard.press("Shift");
    await link.evaluate((element) => element.focus());
    expect(await link.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    const focused = await focusLook(link);
    expect(focused).not.toEqual(resting);
    expect(hovered).toEqual(await pointerHovers(page) ? focused : resting);

    const layout = await settings.locator(".settings-content-section > header").evaluate((header) => {
      const box = (element) => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left };
      };
      const description = header.querySelector("p");
      const link = header.querySelector("a.settings-service-status");
      const descriptionStyle = getComputedStyle(description);
      const linkStyle = getComputedStyle(link);
      return {
        description: box(description),
        link: box(link),
        text: box(header.querySelector(":scope > div")),
        refresh: box(header.querySelector("caffold-settings-refresh-button")),
        descriptionColor: descriptionStyle.color,
        linkColor: linkStyle.color,
        linkDecoration: linkStyle.textDecorationLine,
      };
    });
    expect(layout.link.top).toBeGreaterThanOrEqual(layout.description.bottom - 1);
    expect(Math.abs(layout.link.left - layout.description.left)).toBeLessThanOrEqual(1);
    expect(layout.linkColor).toBe(layout.descriptionColor);
    expect(layout.linkDecoration).toBe("underline");
    const stacked = layout.refresh.top >= layout.link.bottom - 1;
    if (stacked) {
      expect(Math.abs(layout.refresh.left - layout.description.left)).toBeLessThanOrEqual(1);
    } else {
      expect(layout.refresh.left).toBeGreaterThan(layout.text.right - 1);
      expect(Math.abs(layout.refresh.bottom - layout.text.bottom)).toBeLessThanOrEqual(1);
    }

    await revealActionTarget(page, link);
    const popupPromise = page.waitForEvent("popup");
    await activateActionHint(page, /Open Service status in a new tab$/);
    const popup = await popupPromise;
    await expect(popup).toHaveURL(url);
    await popup.close();
  }
});

test("puts the Codex repair section above Usage while Codex needs action", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await serveCodexStatus(page, () => mockCodexStatus({
    readiness: {
      ...mockCodexStatus().readiness,
      state: "signInRequired",
      blocksTaskOperations: true,
      reasonCode: "authenticationRequired",
      diagnosticMessage: "Codex sign-in required.",
    },
  }));

  await page.goto("/settings/codex");
  const settings = page.locator("caffold-settings-codex-page");
  await expect(settings.getByRole("heading", { level: 3 })).toHaveText([
    "Sign-in required",
    "Usage",
    "Agent",
    "Runtime",
    "Updates",
    "CLI and diagnostics",
    "Diagnostic",
  ]);
  await expect(settings.locator(".settings-codex-repair")).toBeInViewport();
  await captureReviewScreenshot(page, testInfo, "settings-codex-repair-first");
});

test("reflows Settings from the detail pane width at maximum Interface scale", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const shouldStack = testInfo.project.name !== "desktop";

  await page.goto("/settings/appearance");
  const appearance = page.locator("caffold-settings-appearance-page");
  await setRange(range(appearance, "interfaceScalePercent"), 120);
  const settingsDetailFontSize = await appearance
    .locator(".settings-field-copy > span:not(.settings-field-label)")
    .first()
    .evaluate((element) => getComputedStyle(element).fontSize);
  await expect(
    appearance.locator(".settings-range-control output").first(),
  ).toHaveCSS("font-size", settingsDetailFontSize);
  const appearanceMetrics = await settingsSurfaceMetrics(appearance, {
    row: appearance.locator(".settings-interface-group .settings-field").first(),
    leading: ".settings-field-copy",
    trailing: ".settings-range-control",
    pageAction: ".settings-reset-all",
    contextAction:
      'button[data-action="reset-setting"][data-setting="interfaceScalePercent"]',
  });
  expect(appearanceMetrics.overflowX).toBe(false);
  expect(appearanceMetrics.stacked).toBe(shouldStack);
  expectSettingsActionTiers(appearanceMetrics, true);
  const appearanceLayout = await appearance.evaluate((element) => {
    const rect = (selector) =>
      element.shadowRoot.querySelector(selector).getBoundingClientRect();
    const interfaceCopy = rect(
      ".settings-interface-group .settings-field-copy",
    );
    const interfaceControl = rect(
      ".settings-interface-group .settings-range-control",
    );
    const conversationControl = rect(
      '[data-setting="conversationTextPx"]',
    );
    const textPreview = rect(".settings-text-preview");
    return {
      interfaceTopDifference: Math.abs(
        interfaceCopy.top - interfaceControl.top,
      ),
      interfaceLeftDifference: Math.abs(
        interfaceCopy.left - interfaceControl.left,
      ),
      textPreviewLeftDifference: Math.abs(
        conversationControl.left - textPreview.left,
      ),
    };
  });
  if (shouldStack) {
    expect(appearanceLayout.interfaceTopDifference).toBeGreaterThan(1);
    expect(appearanceLayout.interfaceLeftDifference).toBeLessThanOrEqual(1);
  } else {
    expect(appearanceLayout.interfaceTopDifference).toBeLessThanOrEqual(1);
  }
  expect(appearanceLayout.textPreviewLeftDifference).toBeLessThanOrEqual(1);
  await captureReviewScreenshot(
    page,
    testInfo,
    "settings-appearance-roles-interface-120",
  );

  await page.goto("/settings/files");
  const files = page.locator("caffold-settings-files-page");
  const filesMetrics = await files.evaluate((element) => {
    const option = element.shadowRoot.querySelector(".settings-files-options label");
    const copy = element.shadowRoot.querySelector(".settings-files-option-copy");
    return {
      overflowX: element.scrollWidth > element.clientWidth,
      optionOverflowX: option.scrollWidth > option.clientWidth,
      copyOverflowX: copy.scrollWidth > copy.clientWidth,
    };
  });
  expect(filesMetrics).toEqual({
    overflowX: false,
    optionOverflowX: false,
    copyOverflowX: false,
  });
  await captureReviewScreenshot(
    page,
    testInfo,
    "settings-files-roles-interface-120",
  );

  await page.goto("/settings/voice");
  const voice = page.locator("caffold-settings-voice-page");
  await expect(voice.getByRole("radio", { name: /^Whisper/ })).toBeVisible();
  const voiceMetrics = await voice.evaluate((element) => {
    const option = element.shadowRoot.querySelector(".settings-voice-options label");
    const copy = element.shadowRoot.querySelector(".settings-voice-option-copy");
    return {
      overflowX: element.scrollWidth > element.clientWidth,
      optionOverflowX: option.scrollWidth > option.clientWidth,
      copyOverflowX: copy.scrollWidth > copy.clientWidth,
    };
  });
  expect(voiceMetrics).toEqual({
    overflowX: false,
    optionOverflowX: false,
    copyOverflowX: false,
  });
  await captureReviewScreenshot(
    page,
    testInfo,
    "settings-voice-roles-interface-120",
  );

  await page.goto("/settings/codex");
  const codex = page.locator("caffold-settings-codex-page");
  const codexMetrics = await settingsSurfaceMetrics(codex, {
    row: codex.locator("caffold-settings-detail-list").first().locator("dl > div").first(),
    leading: "dt",
    trailing: "dd",
    pageAction: ".settings-content-section > header > caffold-settings-refresh-button > button",
  });
  expect(codexMetrics.overflowX).toBe(false);
  expect(codexMetrics.stacked).toBe(shouldStack);
  expectSettingsActionTiers(codexMetrics);
  await expect(codex.locator("caffold-settings-detail-list dd").first()).toHaveCSS(
    "font-size",
    settingsDetailFontSize,
  );
  await expect(codex.locator("[data-codex-usage] dd").first()).toHaveCSS(
    "font-size",
    settingsDetailFontSize,
  );
  await captureReviewScreenshot(
    page,
    testInfo,
    "settings-codex-roles-interface-120",
  );

  await page.goto("/settings/claude");
  const claude = page.locator("caffold-settings-claude-page");
  const claudeMetrics = await settingsSurfaceMetrics(claude, {
    row: claude.locator("[data-claude-agent]").locator("dl > div").first(),
    leading: "dt",
    trailing: "dd",
    pageAction: ".settings-content-section > header > caffold-settings-refresh-button > button",
  });
  expect(claudeMetrics.overflowX).toBe(false);
  expect(claudeMetrics.stacked).toBe(shouldStack);
  expectSettingsActionTiers(claudeMetrics);
  await expect(claude.locator("caffold-settings-detail-list dd").first())
    .toHaveCSS("font-size", settingsDetailFontSize);
  await captureReviewScreenshot(
    page,
    testInfo,
    "settings-claude-roles-interface-120",
  );

  await page.goto("/settings/about");
  const about = page.locator("caffold-settings-about-page");
  const aboutMetrics = await settingsSurfaceMetrics(about, {
    row: about.locator("caffold-settings-detail-list").first().locator("dl > div").first(),
    leading: "dt",
    trailing: "dd",
    pageAction: '[data-action="copy-diagnostics"]',
  });
  expect(aboutMetrics.overflowX).toBe(false);
  expect(aboutMetrics.stacked).toBe(shouldStack);
  expectSettingsActionTiers(aboutMetrics);
  await expect(about.locator("caffold-settings-detail-list dd").first()).toHaveCSS(
    "font-size",
    settingsDetailFontSize,
  );
  await captureReviewScreenshot(
    page,
    testInfo,
    "settings-about-roles-interface-120",
  );
});

test("Appearance offers its other choices, its controls, and the resets of changed values", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.addInitScript(
    ({ key }) => {
      localStorage.setItem(key, JSON.stringify({ themeMode: "dark", codeTextPx: 16 }));
    },
    { key: SETTINGS_KEY },
  );

  await page.goto("/settings/appearance");
  await expect(page.locator("caffold-settings-appearance-page")).toBeVisible();
  await expect.poll(() => workspaceTargets(page, "settings:appearance:")).toEqual([
    ["reset-all", "Reset all"],
    ["theme:system", "Use System theme"],
    ["theme:light", "Use Light theme"],
    ["reset-theme", "Reset theme"],
    ["range:interfaceScalePercent", "Adjust Interface size (100%)"],
    ["range:conversationTextPx", "Adjust Conversation text (14px)"],
    ["range:codeTextPx", "Adjust Code text (16px)"],
    ["reset-setting:codeTextPx", "Reset code text"],
  ]);
});

test("Settings scrolls its section list and the page it presents", { tag: "@desktop" }, async ({
  page,
}) => {
  await page.goto("/settings/keyboard");
  await expect(page.locator("caffold-settings-keyboard-page")).toBeVisible();
  await expect.poll(() =>
    page.locator("caffold-app-shell").evaluate((shell) =>
      shell.keyboardNavigationContexts()
        .flatMap((context) => context.scroll?.surfaces ?? [])
        .filter((surface) => surface.id.startsWith("settings:"))
        .map((surface) => [surface.id, surface.label, surface.scrollport.className]),
    ),
  ).toEqual([
    ["settings:sections:scroll", "Settings sections", "settings-navigator-list"],
    ["settings:keyboard:scroll", "Keyboard", "settings-keyboard-scroll"],
  ]);
});

test("persists file ordering and keeps it across appearance reset", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.addInitScript(
    ({ key }) => {
      if (sessionStorage.getItem("settings-seeded")) {
        return;
      }
      sessionStorage.setItem("settings-seeded", "true");
      localStorage.setItem(
        key,
        JSON.stringify({
          fileTreeSize: "large",
          taskListSize: "compact",
          taskDetailSize: "large",
          codeSize: "default",
          fileSortMode: "invalid",
        }),
      );
    },
    { key: SETTINGS_KEY },
  );

  await page.goto("/settings/files");
  const filesPage = page.locator("caffold-settings-files-page");
  const foldersFirst = filesPage.locator('input[value="folders-first"]');
  const byName = filesPage.locator('input[value="name"]');
  const previewRows = filesPage.locator("caffold-file-tree .file-tree-name");
  await expect(filesPage).toBeVisible();
  await expect(
    page.locator("caffold-settings-workspace .settings-workspace-detail-header"),
  ).toBeVisible();
  await expect(foldersFirst).toBeChecked();
  await expect(byName).not.toBeChecked();
  await expect(previewRows).toHaveText([
    "src", "task-detail.locale.ts", "task-detail.ts", "a.config.ts",
  ]);

  await expect
    .poll(() =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key)), SETTINGS_KEY),
    )
    .toEqual({
      themeMode: "system",
      uiTypefacePreset: "geist-sans",
      codeTypefacePreset: "geist-mono-nerd-font",
      interfaceScalePercent: 100,
      conversationTextPx: 14,
      codeTextPx: 13,
      fileSortMode: "folders-first",
      fileTreeDirection: "ltr",
      actionHintsEnabled: true,
    });

  await activateActionHint(page, "Use All entries by name ordering");
  await expect(byName).toBeChecked();
  await expect(byName).toBeFocused();
  await expect(previewRows).toHaveText([
    "a.config.ts", "src", "task-detail.locale.ts", "task-detail.ts",
  ]);
  const hint = await enterActionHints(page);
  await expect(
    hint.getByRole("button", {
      name: / — Use Folders first ordering$/,
    }),
  ).toBeVisible();
  await expect(
    hint.getByRole("button", {
      name: / — Use All entries by name ordering$/,
    }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key)).fileSortMode,
    SETTINGS_KEY,
  )).toBe("name");
  await page.reload();
  await expect(filesPage.locator('input[value="name"]')).toBeChecked();

  await page.goto("/settings/appearance");
  const appearance = page.locator("caffold-settings-appearance-page");
  await setRange(range(appearance, "interfaceScalePercent"), 120);
  await revealActionTarget(
    page,
    appearance.getByRole("button", { name: "Reset all" }),
  );
  await activateActionHint(page, /Reset all$/);
  await expect.poll(() => page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key)).fileSortMode,
    SETTINGS_KEY,
  )).toBe("name");
  await page.goto("/settings/files");
  await expect(filesPage.locator('input[value="name"]')).toBeChecked();
  await captureReviewScreenshot(page, testInfo, "settings-files-name");
});

test("previews and saves the Files direction independently of the display language", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  await page.goto("/settings/files");
  const files = page.locator("caffold-settings-files-page");
  const ltr = files.getByRole("radio", { name: "من اليسار إلى اليمين" });
  const rtl = files.getByRole("radio", { name: "من اليمين إلى اليسار" });
  const preview = files.locator("caffold-file-tree");
  const scroller = preview.locator(".file-tree-scroll");
  const folder = preview.locator('[data-file-tree-key="src"]');
  const child = preview.locator('[data-file-tree-key="src/task-detail.ts"]');
  const indent = () => child.locator(".file-tree-icon").evaluate((icon) => {
    const rows = icon.getRootNode();
    const parentIcon = rows.querySelector('[data-file-tree-key="src"] .file-tree-icon');
    return icon.getBoundingClientRect().x - parentIcon.getBoundingClientRect().x;
  });

  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(files.getByRole("region", { name: "معاينة شجرة الملفات" })).toBeVisible();
  await expect(ltr).toBeChecked();
  await expect(scroller).toHaveCSS("direction", "ltr");
  await expect.poll(indent).toBeGreaterThan(0);
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await child.press("Enter");
  await expect(child).toHaveAttribute("aria-current", "true");
  await captureReviewScreenshot(page, testInfo, "settings-files-arabic-ltr");

  await rtl.focus();
  await rtl.press("Space");
  await expect(rtl).toBeChecked();
  await expect(scroller).toHaveCSS("direction", "rtl");
  await expect.poll(indent).toBeLessThan(0);
  await expect(child).toHaveAttribute("aria-current", "true");
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key)).fileTreeDirection,
    SETTINGS_KEY,
  )).toBe("rtl");
  await page.reload();
  await expect(rtl).toBeChecked();
  await expect(scroller).toHaveCSS("direction", "rtl");

  await setPageDisplayLocale(page, "ko");
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await expect(files.getByRole("radio", { name: "오른쪽에서 왼쪽으로" })).toBeChecked();
  await expect(files.locator(".file-tree-scroll")).toHaveCSS("direction", "rtl");
  await expect.poll(indent).toBeLessThan(0);
  await expect.poll(() => files.locator(".settings-files-scroll").evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  )).toBe(0);
  await captureReviewScreenshot(page, testInfo, "settings-files-korean-rtl");
});

test("selects, persists, and resolves System, Light, and Dark themes", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/settings/appearance");

  const appearance = page.locator("caffold-settings-appearance-page");
  const system = appearance.getByRole("radio", { name: "System" });
  const light = appearance.getByRole("radio", { name: "Light" });
  const dark = appearance.getByRole("radio", { name: "Dark" });
  const resetTheme = appearance.locator('button[data-action="reset-theme"]');

  await expect(system).toBeChecked();
  await expectThemeState(page, { mode: "system", resolvedTheme: "dark" });
  await expect(resetTheme).toBeDisabled();
  await expect(resetTheme).toBeHidden();
  const systemDarkStyles = await representativeThemeStyles(page);
  await captureReviewScreenshot(page, testInfo, "settings-theme-system-dark");

  await light.check();
  await expect(light).toBeChecked();
  await expectThemeState(page, { mode: "light", resolvedTheme: "light" });
  await expect(resetTheme).toBeEnabled();
  await expect(resetTheme).toBeVisible();
  const lightStyles = await representativeThemeStyles(page);
  await captureReviewScreenshot(page, testInfo, "settings-theme-light");

  for (const key of Object.keys(lightStyles)) {
    expect(
      lightStyles[key],
      `${key} should differ between representative Light and Dark states`,
    ).not.toBe(systemDarkStyles[key]);
  }

  await dark.check();
  await expectThemeState(page, { mode: "dark", resolvedTheme: "dark" });
  await page.emulateMedia({ colorScheme: "light" });
  await expectThemeState(page, { mode: "dark", resolvedTheme: "dark" });
  await page.reload();
  await expect(dark).toBeChecked();
  await expectThemeState(page, { mode: "dark", resolvedTheme: "dark" });

  await system.check();
  await expectThemeState(page, { mode: "system", resolvedTheme: "light" });
  await expect(resetTheme).toBeDisabled();
  await expect(resetTheme).toBeHidden();
  await page.emulateMedia({ colorScheme: "dark" });
  await expectThemeState(page, { mode: "system", resolvedTheme: "dark" });

  await setPageDisplayLocale(page, "ko");
  await expect(appearance.getByRole("radio", { name: "시스템" })).toBeChecked();
  await expect(appearance.getByRole("radio", { name: "라이트" })).toBeVisible();
  await expect(appearance.getByRole("radio", { name: "다크" })).toBeVisible();
});

test("hands Action Hints off to native Appearance controls", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.goto("/settings/appearance");

  const appearance = page.locator("caffold-settings-appearance-page");
  const light = appearance.getByRole("radio", { name: "Light" });
  const conversationRange = range(appearance, "conversationTextPx");
  await expect(appearance.getByRole("radio", { name: "System" })).toBeChecked();

  await activateActionHint(page, "Use Light theme");
  await expect(light).toBeChecked();
  await expect(light).toBeFocused();

  const hint = await enterActionHints(page);
  await expect(hint.getByLabel(/ — Use System theme$/)).toBeVisible();
  await expect(hint.getByLabel(/ — Use Light theme$/)).toHaveCount(0);
  await expect(
    hint.getByLabel(/ — Adjust Conversation text \(14px\)$/),
  ).toBeVisible();
  await captureReviewScreenshot(
    page,
    testInfo,
    "settings-appearance-native-control-hints",
  );
  await page.keyboard.press("Escape");

  await conversationRange.evaluate((control) => {
    control.dataset.actionHintIdentity = "retained";
    control.scrollIntoView({ block: "center", inline: "nearest" });
  });
  await page.evaluate(() => new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }));
  await activateActionHint(page, "Adjust Conversation text (14px)");
  await expect(conversationRange).toBeFocused();
  await conversationRange.press("ArrowRight");
  await expect(conversationRange).toHaveValue("15");
  await expect(conversationRange).toHaveAttribute(
    "data-action-hint-identity",
    "retained",
  );
  await expect(conversationRange).toBeFocused();
  await expect(
    appearance.locator('output[data-setting-value="conversationTextPx"]'),
  ).toHaveText("15px");
});

test("turns keyboard navigation off through its declared switch", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.goto("/settings/keyboard");

  const setting = page.getByRole("switch", { name: "Keyboard navigation" });
  const shortcutList = page.locator(
    "caffold-settings-keyboard-page caffold-keyboard-shortcut-list",
  );
  const surface = page.locator(".task-workspace-surface");
  await expect(setting).toBeChecked();
  await expect(setting).toHaveAccessibleDescription(
    "Enable keyboard shortcuts outside editing fields.",
  );
  // F and its key combination both show the available actions.
  const showActions = shortcutList.getByText("Show available actions", {
    exact: true,
  });
  await expect(showActions).toHaveCount(2);
  await expect(showActions.first()).toBeVisible();
  await expect(shortcutList.getByText("Scroll left or right", {
    exact: true,
  })).toBeVisible();
  // The key combinations sit last and say they do not need the switch.
  await expect(shortcutList.getByRole("heading", { name: "Key combinations" })).toBeVisible();
  await expect(page.locator("caffold-settings-keyboard-page")).toContainText(
    "Single keys need Keyboard navigation on; key combinations always work.",
  );
  // The page says what the switch is for and leaves the keys to the list.
  await expect(page.locator("caffold-settings-keyboard-page")).toContainText(
    "Navigate Caffold with single keys when you are not typing.",
  );
  await expect(page.locator("caffold-settings-keyboard-page")).not.toContainText(
    "H/L to move horizontally",
  );
  await captureReviewScreenshot(
    page,
    testInfo,
    "settings-keyboard-shortcuts",
  );

  await activateActionHint(page, "Turn keyboard navigation off");
  await expect(actionHintDialog(page)).toBeHidden();
  await expect(setting).not.toBeChecked();
  await expect(setting).toBeFocused();
  await expect(shortcutList).toBeVisible();

  const consumed = await surface.evaluate((element) => {
    const dispatch = (key, code) => {
      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        composed: true,
        cancelable: true,
        code,
        key,
      });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    return {
      hints: dispatch("f", "KeyF"),
      scroll: dispatch("s", "KeyS"),
    };
  });
  expect(consumed).toEqual({ hints: false, scroll: false });
  await expect(actionHintDialog(page)).toBeHidden();

  await setting.check();
  await expect(setting).toBeChecked();
  const hint = await enterActionHints(page);
  await expect(hint.getByLabel(/ — Turn keyboard navigation off$/)).toBeVisible();
  await page.keyboard.press("Escape");
});

test("updates independent ranges live without replacing their DOM", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.goto("/settings/appearance");
  const settingsPage = page.locator("caffold-settings-appearance-page");
  await expect(settingsPage).toBeVisible();

  const interfaceRange = range(settingsPage, "interfaceScalePercent");
  const conversationRange = range(settingsPage, "conversationTextPx");
  const codeRange = range(settingsPage, "codeTextPx");
  const resetAll = settingsPage.getByRole("button", { name: "Reset all" });
  await expect(resetAll).toBeVisible();
  await expect(resetAll).toBeDisabled();
  await expect(resetAll.locator(".settings-button-icon")).toHaveCount(1);
  await expect(interfaceRange).toHaveAttribute("min", "90");
  await expect(interfaceRange).toHaveAttribute("max", "120");
  await expect(interfaceRange).toHaveAttribute("step", "5");
  await expect(conversationRange).toHaveAttribute("min", "11");
  await expect(conversationRange).toHaveAttribute("max", "24");
  await expect(codeRange).toHaveAttribute("min", "8");
  await expect(codeRange).toHaveAttribute("max", "24");

  const settingsSmallText = settingsPage
    .locator(".settings-field-copy > span:not(.settings-field-label)")
    .first();
  // Settings text is 0.8125rem, so it follows the Interface size with no floor.
  const textAndRemSize = () =>
    settingsSmallText.evaluate((element) => {
      const probe = document.createElement("span");
      probe.style.fontSize = "0.8125rem";
      document.body.append(probe);
      const expected = getComputedStyle(probe).fontSize;
      probe.remove();
      return [getComputedStyle(element).fontSize, expected];
    });
  const [fullSize, fullExpected] = await textAndRemSize();
  expect(fullSize).toBe(fullExpected);
  await setRange(interfaceRange, 90);
  await expect
    .poll(async () => {
      const [size, expected] = await textAndRemSize();
      return size === expected && Number.parseFloat(size) < Number.parseFloat(fullSize);
    })
    .toBe(true);
  await setRange(interfaceRange, 100);

  const inlineResets = settingsPage.locator(".settings-inline-reset");
  await expect(inlineResets).toHaveCount(4);
  for (const reset of await inlineResets.all()) {
    await expect(reset).toBeHidden();
  }

  const responsiveDefaults = await page.evaluate(() => ({
    coarse: matchMedia("(pointer: coarse)").matches,
    narrow: matchMedia("(max-width: 520px)").matches,
    rootFontSize: getComputedStyle(document.documentElement).fontSize,
    touchAction: getComputedStyle(document.documentElement).touchAction,
    targetFloor: getComputedStyle(document.documentElement)
      .getPropertyValue("--interface-target-floor")
      .trim(),
  }));
  const touchInterface = responsiveDefaults.coarse || responsiveDefaults.narrow;
  expect(responsiveDefaults.rootFontSize).toBe(touchInterface ? "17px" : "16px");
  expect(responsiveDefaults.touchAction).toBe("manipulation");
  expect(responsiveDefaults.targetFloor).toBe(touchInterface ? "40px" : "0px");

  await setRange(interfaceRange, 105);
  const settingsControlTiers = await settingsPage.evaluate((element) => {
    const tokenHeight = (token) => {
      const probe = document.createElement("div");
      probe.style.cssText = `position:fixed;height:var(${token})`;
      document.body.append(probe);
      const value = probe.getBoundingClientRect().height;
      probe.remove();
      return value;
    };

    const height = (selector) =>
      element.shadowRoot.querySelector(selector).getBoundingClientRect().height;

    const visualHeight = (selector) => {
      const control = element.shadowRoot.querySelector(selector);
      const box = control.getBoundingClientRect();
      const inset = Number.parseFloat(
        getComputedStyle(control, "::before").top,
      );
      return box.height - inset * 2;
    };

    return {
      regularHit: tokenHeight("--interface-control-hit-size"),
      regularVisual: tokenHeight("--interface-control-visual-size"),
      compactVisual: tokenHeight("--interface-compact-visual-size"),
      // The shared button draws its edge on its own box.
      resetAllVisual: height(".settings-reset-all"),
      resetOneVisual: visualHeight(
        'button[data-setting="interfaceScalePercent"]',
      ),
    };
  });
  expect(settingsControlTiers.resetAllVisual).toBeCloseTo(
    settingsControlTiers.regularVisual,
    1,
  );
  expect(settingsControlTiers.resetOneVisual).toBeCloseTo(
    settingsControlTiers.compactVisual,
    1,
  );

  await setRange(interfaceRange, 100);
  await expect(
    settingsPage.locator(".settings-conversation-message p").first(),
  ).toHaveCSS("font-size", "14px");
  await expect(settingsPage.locator(".settings-code-preview")).toHaveCSS(
    "font-size",
    "13px",
  );

  await interfaceRange.evaluate((element) => {
    element.dataset.instanceMarker = "stable";
  });
  await interfaceRange.focus();
  await interfaceRange.press("ArrowRight");
  await expect(interfaceRange).toHaveValue("105");
  await expect(interfaceRange).toHaveAttribute("data-instance-marker", "stable");
  await expect(interfaceRange).toBeFocused();
  await expect(
    settingsPage.locator(".settings-conversation-message p").first(),
  ).toHaveCSS("font-size", "14px");
  await expect(settingsPage.locator(".settings-code-preview")).toHaveCSS(
    "font-size",
    "13px",
  );
  const interfaceReset = settingsPage.getByRole("button", {
    name: "Reset interface size",
  });
  await expect(interfaceReset).toBeVisible();
  await expect(interfaceReset).toHaveAttribute("title", "Reset interface size");
  await expect(interfaceReset.locator(".settings-button-icon")).toHaveCount(1);

  await setRange(conversationRange, 20);
  await setRange(codeRange, 18);
  await expect(
    settingsPage.locator(".settings-conversation-message p").first(),
  ).toHaveCSS("font-size", "20px");
  await expect(settingsPage.locator(".settings-code-preview")).toHaveCSS(
    "font-size",
    "18px",
  );
  await expect(
    settingsPage.getByRole("button", { name: "Reset conversation text" }),
  ).toBeVisible();
  await expect(
    settingsPage.getByRole("button", { name: "Reset code text" }),
  ).toBeVisible();

  await page.evaluate(() => customElements.whenDefined("caffold-composer"));
  const semanticProbe = await page.evaluate(async () => {
    const github = document.createElement("caffold-github-markdown");
    github.html = "<p>Conversation <code>code</code></p>";
    const composer = document.createElement("caffold-composer");
    composer.setContext({ mode: "create", cwd: "." });
    document.body.append(github, composer);
    await github.updateComplete;
    const githubBody = github.shadowRoot.querySelector("p");
    const githubCode = github.shadowRoot.querySelector("code");

    // The Composer draws in its root, and its turn options in theirs.
    const textarea = composer.shadowRoot.querySelector("textarea");
    const modelButton = composer.shadowRoot
      .querySelector("caffold-turn-options")
      .shadowRoot.querySelector("caffold-model-picker")
      .shadowRoot.querySelector(".task-model-button");

    const result = {
      githubBody: getComputedStyle(githubBody).fontSize,
      githubCode: getComputedStyle(githubCode).fontSize,
      textarea: getComputedStyle(textarea).fontSize,
      modelButton: getComputedStyle(modelButton).fontSize,
    };
    github.remove();
    composer.remove();
    return result;
  });
  expect(semanticProbe.githubBody).toBe("20px");
  expect(semanticProbe.githubCode).toBe("18px");
  expect(semanticProbe.textarea).toBe("20px");
  expect(semanticProbe.modelButton).not.toBe("20px");

  await expect(settingsPage.locator(".settings-interface-preview")).toHaveCount(
    0,
  );
  await expect(settingsPage.locator(".settings-text-preview")).toHaveCount(1);
  await expect(settingsPage.locator(".settings-conversation-preview")).toHaveCount(
    1,
  );
  await expect(settingsPage.locator(".settings-code-preview")).toHaveCount(1);

  if (touchInterface) {
    for (const control of [
      settingsPage.locator(".settings-reset-all"),
      interfaceReset,
    ]) {
      // Its touch area is its box, or its `::before` where that reaches past it.
      const touchHeight = await control.evaluate((element) => {
        const box = element.getBoundingClientRect().height;
        const top = Number.parseFloat(getComputedStyle(element, "::before").top);
        return top < 0 ? box - 2 * top : box;
      });
      // The computed outset is rounded to hundredths of a pixel.
      expect(touchHeight).toBeGreaterThanOrEqual(39.95);
    }
  }

  await captureReviewScreenshot(page, testInfo, "settings-appearance");
  await page.reload();
  await expect(interfaceRange).toHaveValue("105");
  await expect(conversationRange).toHaveValue("20");
  await expect(codeRange).toHaveValue("18");

  await settingsPage
    .locator(
      'button[data-action="reset-setting"][data-setting="conversationTextPx"]',
    )
    .click();
  await expect(conversationRange).toHaveValue("14");
  await expect(
    settingsPage.locator(
      'button[data-action="reset-setting"][data-setting="conversationTextPx"]',
    ),
  ).toBeHidden();
  await expect(interfaceRange).toHaveValue("105");
  await expect(codeRange).toHaveValue("18");

  await settingsPage.locator('button[data-action="reset-appearance"]').click();
  await expect(interfaceRange).toHaveValue("100");
  await expect(conversationRange).toHaveValue("14");
  await expect(codeRange).toHaveValue("13");
  for (const reset of await inlineResets.all()) {
    await expect(reset).toBeHidden();
  }
});

test("applies extreme values to the retained Review code viewer", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await page.goto("/settings/appearance");
  const settingsPage = page.locator("caffold-settings-appearance-page");
  await setRange(range(settingsPage, "interfaceScalePercent"), 120);
  await setRange(range(settingsPage, "conversationTextPx"), 11);
  await setRange(range(settingsPage, "codeTextPx"), 24);

  const viewer = await page.evaluateHandle(() => {
    const element = document.createElement("caffold-review-file-viewer");
    element.style.cssText = "position:fixed;inset:0;z-index:1000;background:var(--surface)";
    element.setFile({
      path: "src/example.rs",
      name: "example.rs",
      size: 24,
      modifiedMs: null,
      content: "fn example() {}",
      language: "Rust",
    });
    document.body.append(element);
    return element;
  });
  await expect(page.locator("caffold-code-viewer .code-lines")).toHaveCSS(
    "font-size",
    "24px",
  );
  await expect(page.locator("caffold-code-viewer .code-lines")).toHaveCSS(
    "text-size-adjust",
    "100%",
  );
  const fileToolbarTiers = await page.locator(
    "caffold-review-file-viewer .file-details-button",
  ).evaluate((info) => {
    const tokenProbe = document.createElement("div");
    tokenProbe.style.cssText =
      "position:fixed;height:var(--interface-compact-hit-size)";
    document.body.append(tokenProbe);
    const compact = tokenProbe.getBoundingClientRect().height;
    tokenProbe.remove();
    return { compact, info: info.getBoundingClientRect().height };
  });
  expect(fileToolbarTiers.info).toBeCloseTo(fileToolbarTiers.compact, 1);

  await page.locator("caffold-review-file-viewer").evaluate((element) => {
    element.setDiff({
      path: "src/example.rs",
      repoRelativePath: "src/example.rs",
      kind: "Working tree",
      repository: { rootPath: "src" },
      diff: "@@ -1 +1 @@\n-old line\n+new line",
    });
  });
  await expect(page.locator("caffold-diff-viewer .diff-lines")).toHaveCSS(
    "font-size",
    "24px",
  );
  await expect(page.locator("caffold-diff-viewer .diff-lines")).toHaveCSS(
    "text-size-adjust",
    "100%",
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    )
    .toBe(true);
  await viewer.dispose();
});

test("keeps mixed surfaces reflowed across appearance extremes", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.goto("/settings/appearance");
  const settingsPage = page.locator("caffold-settings-appearance-page");
  const combinations = [
    [100, 15, 13],
    [90, 11, 8],
    [120, 24, 24],
    [90, 24, 24],
    [120, 11, 8],
  ];

  for (const [interfaceValue, conversationValue, codeValue] of combinations) {
    await setRange(range(settingsPage, "interfaceScalePercent"), interfaceValue);
    await setRange(range(settingsPage, "conversationTextPx"), conversationValue);
    await setRange(range(settingsPage, "codeTextPx"), codeValue);

    await expect(
      settingsPage.locator(".settings-conversation-message p").first(),
    ).toHaveCSS("font-size", `${conversationValue}px`);
    await expect(settingsPage.locator(".settings-code-preview")).toHaveCSS(
      "font-size",
      `${codeValue}px`,
    );
    await expect
      .poll(() =>
        settingsPage.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      )
      .toBe(true);
  }

  await setRange(range(settingsPage, "interfaceScalePercent"), 120);
  await setRange(range(settingsPage, "conversationTextPx"), 24);
  await setRange(range(settingsPage, "codeTextPx"), 24);
  const mixedMetrics = await page.evaluate(async () => {
    await customElements.whenDefined("caffold-composer");
    const host = document.createElement("section");
    host.style.cssText =
      "position:fixed;inset:0;z-index:100;background:var(--surface);overflow:auto;padding:1rem";
    document.body.append(host);

    const approval = document.createElement("caffold-approval");
    approval.taskId = "appearance-preview";
    approval.request = {
      approvalId: "appearance-approval",
      title: "Approval",
      reason: "Review the requested command before continuing.",
      command: "cargo test --all-targets",
      decisions: ["deny", "allow"],
    };
    host.append(approval);

    const composer = document.createElement("caffold-composer");
    composer.setContext({ mode: "create", cwd: "." });
    host.append(composer);

    const github = document.createElement("caffold-github-markdown");
    github.html = "<p>Long-form review <code>const value = 1;</code></p>";
    host.append(github);
    await github.updateComplete;
    await approval.updateComplete;

    const approvalText = approval.shadowRoot.querySelector("p");
    const approvalCode = approval.shadowRoot.querySelector("pre");
    const textarea = composer.shadowRoot.querySelector("textarea");
    const send = composer.shadowRoot.querySelector(".task-primary-action-button");
    const githubText = github.shadowRoot.querySelector("p");
    const githubCode = github.shadowRoot.querySelector("code");
    const metric = (element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return {
        fontSize: style.fontSize,
        height: box.height,
        right: box.right,
      };
    };
    const result = {
      viewportWidth: innerWidth,
      documentOverflow:
        document.documentElement.scrollWidth > document.documentElement.clientWidth,
      approvalText: metric(approvalText),
      approvalCode: metric(approvalCode),
      textarea: metric(textarea),
      send: metric(send),
      githubText: metric(githubText),
      githubCode: metric(githubCode),
    };
    host.remove();
    return result;
  });
  expect(mixedMetrics.documentOverflow).toBe(false);
  expect(mixedMetrics.approvalText.fontSize).toBe("24px");
  expect(mixedMetrics.approvalCode.fontSize).toBe("24px");
  expect(mixedMetrics.textarea.fontSize).toBe("24px");
  expect(mixedMetrics.githubText.fontSize).toBe("24px");
  expect(mixedMetrics.githubCode.fontSize).toBe("24px");
  for (const control of [mixedMetrics.send]) {
    expect(control.height).toBeGreaterThanOrEqual(
      testInfo.project.name === "desktop" ? 38 : 40,
    );
    expect(control.right).toBeLessThanOrEqual(mixedMetrics.viewportWidth);
  }

  if (testInfo.project.name === "desktop") {
    await page.setViewportSize({ width: 640, height: 400 });
    await expect
      .poll(() =>
        settingsPage.evaluate(
          (element) =>
            element.scrollWidth <= element.clientWidth &&
            document.documentElement.scrollWidth <=
              document.documentElement.clientWidth,
        ),
      )
      .toBe(true);
  }
});

test("keeps model picker chrome compact and scales it only with Interface", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  // At phone width the approval-mode control is its shield alone.
  const shownIcons = testInfo.project.name === "phone" ? ["send", "permission"] : ["send"];
  await page.goto("/settings/appearance");
  const settingsPage = page.locator("caffold-settings-appearance-page");
  const interfaceRange = range(settingsPage, "interfaceScalePercent");
  const conversationRange = range(settingsPage, "conversationTextPx");
  const codeRange = range(settingsPage, "codeTextPx");

  await page.evaluate(() => customElements.whenDefined("caffold-composer"));
  await page.evaluate(() => {
    const host = document.createElement("section");
    host.dataset.appearancePickerProbe = "";
    host.style.cssText =
      "position:fixed;inset:0;z-index:100;background:var(--surface);overflow:auto";
    const composer = document.createElement("caffold-composer");
    composer.setContext({ mode: "create", cwd: "." });
    host.append(composer);
    document.body.append(host);
  });

  const composer = page.locator(
    "[data-appearance-picker-probe] caffold-composer",
  );
  const modelButton = composer.getByRole("button", {
    name: /Choose model/,
  });
  await expect(modelButton).toContainText("5.6 Sol");

  await setRange(interfaceRange, 90);
  await setRange(conversationRange, 11);
  await setRange(codeRange, 8);
  await modelButton.click();
  const popover = composer.getByRole("menu", {
    name: /Model.*options/,
  });
  await expect(popover).toBeVisible();
  const compact = await modelPickerMetrics(composer);
  await expect(modelButton).toHaveText("5.6 Sol · low");
  await expect(
    composer.getByRole("button", { name: "Choose approval mode" }),
  ).toHaveText("Auto review");
  expect(compact.modelButtonFontSize / compact.rootFontSize).toBeCloseTo(
    0.75,
    2,
  );
  expect(compact.permissionButtonFontSize / compact.rootFontSize).toBeCloseTo(
    0.75,
    2,
  );
  expect(compact.titleFontSize / compact.rootFontSize).toBeCloseTo(0.875, 2);
  expect(compact.toolbarPadding / compact.rootFontSize).toBeCloseTo(0.25, 2);
  expect(compact.toolbarGap / compact.rootFontSize).toBeCloseTo(0.5, 2);
  expect(compact.popoverPadding / compact.rootFontSize).toBeCloseTo(0.5, 2);
  expect(compact.optionPadding / compact.rootFontSize).toBeCloseTo(0.375, 2);
  expect(compact.optionGap / compact.rootFontSize).toBeCloseTo(0.5, 2);
  expect(compact.modelButtonIconCount).toBe(0);
  expect(compact.permissionButtonIconCount).toBe(shownIcons.length - 1);
  expect(compact.modelButtonBackground).not.toBe("rgba(0, 0, 0, 0)");
  expect(compact.permissionButtonBackground).not.toBe("rgba(0, 0, 0, 0)");
  expect(compact.modelButtonOverflow).toBe(false);
  expect(compact.permissionButtonOverflow).toBe(false);
  expect(compact.modelPickerDeadSpace).toBeLessThanOrEqual(1);
  expect(compact.chipGap).toBeGreaterThanOrEqual(0);
  expect(compact.chipGap).toBeLessThanOrEqual(compact.toolbarGap + 1);
  expectComposerIconsCentered(compact, shownIcons);

  await setRange(conversationRange, 24);
  await setRange(codeRange, 24);
  const contentAxesChanged = await modelPickerMetrics(composer);
  expect(stableModelPickerMetrics(contentAxesChanged)).toEqual(
    stableModelPickerMetrics(compact),
  );

  await setRange(interfaceRange, 120);
  const spacious = await modelPickerMetrics(composer);
  const interfaceRatio = spacious.rootFontSize / compact.rootFontSize;
  expect(interfaceRatio).toBeCloseTo(4 / 3, 2);
  for (const property of [
    "modelButtonFontSize",
    "permissionButtonFontSize",
    "titleFontSize",
    "toolbarPadding",
    "toolbarGap",
    "popoverPadding",
    "optionPadding",
    "optionGap",
  ]) {
    expect(spacious[property] / compact[property]).toBeCloseTo(interfaceRatio, 2);
  }
  expect(spacious.modelButtonHeight).toBeGreaterThanOrEqual(
    compact.modelButtonHeight,
  );
  expect(compact.modelButtonHeight).toBeCloseTo(compact.compactVisualSize, 1);
  expect(spacious.modelButtonHeight).toBeCloseTo(spacious.compactVisualSize, 1);
  expect(spacious.optionHeight).toBeGreaterThanOrEqual(compact.optionHeight);
  expect(compact.optionHeight).toBeGreaterThanOrEqual(
    minimumModelOptionHeight(compact) - 0.01,
  );
  expect(spacious.optionHeight).toBeGreaterThanOrEqual(
    minimumModelOptionHeight(spacious) - 0.01,
  );
  expect(spacious.modelButtonOverflow).toBe(false);
  expect(spacious.permissionButtonOverflow).toBe(false);
  expect(spacious.toolbarOverflow).toBe(false);
  expect(spacious.modelPickerDeadSpace).toBeLessThanOrEqual(1);
  expect(spacious.chipGap).toBeGreaterThanOrEqual(0);
  expect(spacious.chipGap).toBeLessThanOrEqual(spacious.toolbarGap + 1);
  expectComposerIconsCentered(spacious, shownIcons);
  expect(compact.overflowX).toBe(false);
  expect(spacious.overflowX).toBe(false);
});

function range(settingsPage, name) {
  return settingsPage.locator(`input[type="range"][data-setting="${name}"]`);
}

function minimumModelOptionHeight(metrics) {
  return Math.max(metrics.rootFontSize * 2.125, metrics.targetFloor - 2);
}

async function setRange(locator, value) {
  await locator.evaluate((element, nextValue) => {
    element.value = `${nextValue}`;
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

async function installPushBrowserMock(
  page,
  { permission = "default", initialSubscription = false } = {},
) {
  await page.addInitScript(({ permission, initialSubscription }) => {
    const state = {
      permission,
      permissionCalls: 0,
      subscription: null,
      subscribeCalls: 0,
      unsubscribeCalls: 0,
    };

    const createSubscription = () => ({
      endpoint: "https://push.example.test/current",
      expirationTime: null,

      toJSON() {
        return { keys: { p256dh: "browser-public", auth: "browser-auth" } };
      },

      async unsubscribe() {
        state.unsubscribeCalls += 1;
        state.subscription = null;
        return true;
      },
    });

    if (initialSubscription) {
      state.subscription = createSubscription();
    }
    window.__pushMock = state;

    class MockNotification {
      static get permission() {
        return state.permission;
      }

      static async requestPermission() {
        state.permissionCalls += 1;
        state.permission = "granted";
        return state.permission;
      }
    }
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: MockNotification,
    });

    const pushManager = {
      async getSubscription() {
        return state.subscription;
      },

      async subscribe() {
        state.subscribeCalls += 1;
        state.subscription = createSubscription();
        return state.subscription;
      },
    };
    Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", {
      configurable: true,
      get: () => pushManager,
    });
  }, { permission, initialSubscription });
}

async function settingsSurfaceMetrics(surface, selectors) {
  const part = async (locator) => locator.first().elementHandle();
  const row = selectors.row;
  const parts = {
    leading: await part(row.locator(selectors.leading)),
    trailing: await part(row.locator(selectors.trailing)),
    scroll: await part(surface.locator(".settings-scroll, .settings-content-scroll")),
    pageAction: selectors.pageAction ? await part(surface.locator(selectors.pageAction)) : null,
    contextAction: selectors.contextAction ? await part(surface.locator(selectors.contextAction)) : null,
  };

  return surface.evaluate((element, parts) => {
    const number = (value) => Number.parseFloat(value) || 0;

    const tokenHeight = (token) => {
      const probe = document.createElement("div");
      probe.style.cssText = `position:fixed;height:var(${token})`;
      document.body.append(probe);
      const height = probe.getBoundingClientRect().height;
      probe.remove();
      return height;
    };

    const actionMetric = (action) => {
      if (!action) {
        return null;
      }
      const box = action.getBoundingClientRect();
      const inset = number(getComputedStyle(action, "::before").top);
      return {
        height: box.height,
        visualHeight: box.height - inset * 2,
      };
    };

    const leading = parts.leading.getBoundingClientRect();
    const trailing = parts.trailing.getBoundingClientRect();
    const scroll = parts.scroll;

    return {
      overflowX:
        element.scrollWidth > element.clientWidth ||
        scroll.scrollWidth > scroll.clientWidth,
      stacked: trailing.top >= leading.bottom - 1,
      regularHit: tokenHeight("--interface-control-hit-size"),
      regularVisual: tokenHeight("--interface-control-visual-size"),
      compactHit: tokenHeight("--interface-compact-hit-size"),
      compactVisual: tokenHeight("--interface-compact-visual-size"),
      pageAction: actionMetric(parts.pageAction),
      contextAction: actionMetric(parts.contextAction),
    };
  }, parts);
}

function expectSettingsActionTiers(metrics, hasContextAction = false) {
  expect(metrics.pageAction.height).toBeCloseTo(metrics.regularHit, 1);
  expect(metrics.pageAction.visualHeight).toBeCloseTo(metrics.regularVisual, 1);
  if (hasContextAction) {
    expect(metrics.contextAction.height).toBeCloseTo(metrics.compactHit, 1);
    expect(metrics.contextAction.visualHeight).toBeCloseTo(
      metrics.compactVisual,
      1,
    );
  }
}

async function pageActionShape(action) {
  return action.evaluate((element) => {
    const style = getComputedStyle(element);
    const frame = getComputedStyle(element, "::before");
    const icon = element.querySelector("svg").getBoundingClientRect();
    return {
      display: style.display,
      alignItems: style.alignItems,
      height: element.getBoundingClientRect().height,
      padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
      columnGap: style.columnGap,
      iconColumn: element.firstElementChild.getBoundingClientRect().width,
      iconSize: [icon.width, icon.height],
      text: [style.fontSize, style.fontWeight, style.lineHeight, style.color],
      frame: [
        frame.top,
        frame.right,
        frame.bottom,
        frame.left,
        frame.borderTopWidth,
        frame.borderTopStyle,
        frame.borderTopColor,
        frame.borderTopLeftRadius,
        frame.backgroundColor,
      ],
    };
  });
}

/** The section right under the page header, and where each headed list sits. */
function headedSectionLayout(content) {
  const shown = (element, step) => {
    let current = element;
    while (current?.hidden) {
      current = current[step];
    }
    return current;
  };

  const round = (value) => Math.round(value * 10) / 10;

  const header = content.querySelector(":scope > header");
  const sections = [...content.querySelectorAll(":scope > section:not([hidden])")]
    .filter((section) =>
      section.querySelector(":scope > h3 + caffold-settings-detail-list"))
    .map((section) => {
      const heading = section.querySelector(":scope > h3");
      const box = heading.getBoundingClientRect();
      const above = shown(section.previousElementSibling, "previousElementSibling");
      const style = getComputedStyle(heading);
      return {
        heading: heading.textContent,
        gapAbove: round(box.top - above.getBoundingClientRect().bottom),
        headingInset: round(box.top - section.getBoundingClientRect().top),
        listGap: round(heading.nextElementSibling.getBoundingClientRect().top - box.bottom),
        font: [style.fontSize, style.fontWeight, style.lineHeight],
      };
    });
  const first = shown(header.nextElementSibling, "nextElementSibling");
  return {
    first: first.querySelector(":scope > h3")?.textContent ?? null,
    sections,
  };
}

async function modelPickerMetrics(composer) {
  return composer.evaluate((host) => {
    // The Composer draws in its root, and its turn options in theirs.
    const element = host.shadowRoot;
    const turnOptions = element.querySelector("caffold-turn-options").shadowRoot;
    const modelPicker = turnOptions.querySelector("caffold-model-picker").shadowRoot;
    const permissionPicker = turnOptions.querySelector("caffold-permission-picker").shadowRoot;
    const rootStyle = getComputedStyle(document.documentElement);
    const toolbar = element.querySelector(".task-composer-toolbar");
    const modelButton = modelPicker.querySelector(".task-model-button");
    const permissionButton = permissionPicker.querySelector(".task-permission-button");
    const popover = modelPicker.querySelector(".task-model-popover");
    const option = popover.querySelector(".task-model-option");
    const title = option.querySelector("strong");
    const toolbarStyle = getComputedStyle(toolbar);
    const popoverStyle = getComputedStyle(popover);
    const optionStyle = getComputedStyle(option);
    const modelButtonStyle = getComputedStyle(modelButton);
    const permissionButtonStyle = getComputedStyle(permissionButton);
    const modelPickerRect = modelPicker.host.getBoundingClientRect();
    const modelButtonRect = modelButton.getBoundingClientRect();
    const permissionButtonRect = permissionButton.getBoundingClientRect();

    const number = (value) => Number.parseFloat(value) || 0;

    const tokenHeight = (token) => {
      const probe = document.createElement("div");
      probe.style.cssText = `position:fixed;height:var(${token})`;
      document.body.append(probe);
      const height = probe.getBoundingClientRect().height;
      probe.remove();
      return height;
    };

    const shown = (icon) => icon && getComputedStyle(icon).display !== "none";

    const permissionIcon = permissionButton.querySelector("svg.task-permission-icon");
    const iconGeometry = [
      ["send", element.querySelector(".task-primary-action-button"), element.querySelector(".task-primary-action-icon")],
      ...(shown(permissionIcon) ? [["permission", permissionButton, permissionIcon]] : []),
    ].map(([name, button, icon]) => {
      const buttonBox = button.getBoundingClientRect();
      const iconBox = icon?.getBoundingClientRect();
      const glyphBox = icon?.getBBox?.();
      const viewBox = icon?.viewBox?.baseVal;
      return {
        name,
        tagName: icon?.tagName?.toLowerCase() ?? "",
        outerAspectDelta: Math.abs(iconBox.width - iconBox.height),
        buttonCenterDeltaY: Math.abs(
          iconBox.top + iconBox.height / 2 - (buttonBox.top + buttonBox.height / 2),
        ),
        glyphCenterDeltaX: Math.abs(
          glyphBox.x + glyphBox.width / 2 - (viewBox.x + viewBox.width / 2),
        ),
        glyphCenterDeltaY: Math.abs(
          glyphBox.y + glyphBox.height / 2 - (viewBox.y + viewBox.height / 2),
        ),
      };
    });

    return {
      rootFontSize: number(rootStyle.fontSize),
      targetFloor: number(rootStyle.getPropertyValue("--interface-target-floor")),
      compactVisualSize: tokenHeight("--interface-compact-visual-size"),
      titleFontSize: number(getComputedStyle(title).fontSize),
      modelButtonFontSize: number(getComputedStyle(modelButton).fontSize),
      permissionButtonFontSize: number(
        getComputedStyle(permissionButton).fontSize,
      ),
      modelButtonBackground: modelButtonStyle.backgroundColor,
      permissionButtonBackground: permissionButtonStyle.backgroundColor,
      modelButtonIconCount: modelButton.querySelectorAll("svg").length,
      permissionButtonIconCount: [...permissionButton.querySelectorAll("svg")].filter(shown)
        .length,
      modelButtonOverflow: modelButton.scrollWidth > modelButton.clientWidth,
      permissionButtonOverflow:
        permissionButton.scrollWidth > permissionButton.clientWidth,
      modelPickerDeadSpace: modelPickerRect.width - modelButtonRect.width,
      chipGap: permissionButtonRect.left - modelButtonRect.right,
      toolbarOverflow: toolbar.scrollWidth > toolbar.clientWidth,
      toolbarPadding: number(toolbarStyle.paddingTop),
      toolbarGap: number(toolbarStyle.columnGap),
      modelButtonHeight: modelButton.getBoundingClientRect().height,
      popoverPadding: number(popoverStyle.paddingTop),
      optionPadding: number(optionStyle.paddingTop),
      optionGap: number(optionStyle.columnGap),
      optionHeight: option.getBoundingClientRect().height,
      iconGeometry,
      overflowX:
        popover.scrollWidth > popover.clientWidth ||
        document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });
}

function stableModelPickerMetrics(metrics) {
  const {
    modelButtonBackground: _modelButtonBackground,
    permissionButtonBackground: _permissionButtonBackground,
    ...stableMetrics
  } = metrics;
  return stableMetrics;
}

function expectComposerIconsCentered(metrics, names) {
  expect(metrics.iconGeometry.map(({ name }) => name)).toEqual(names);
  for (const icon of metrics.iconGeometry) {
    expect(icon.tagName, `${icon.name} must use an SVG icon`).toBe("svg");
    expect(icon.outerAspectDelta, `${icon.name} must use a square slot`).toBeLessThanOrEqual(
      0.1,
    );
    expect(
      icon.buttonCenterDeltaY,
      `${icon.name} must be vertically centered in its control`,
    ).toBeLessThanOrEqual(0.5);
    expect(
      icon.glyphCenterDeltaX,
      `${icon.name} glyph must be centered in its SVG view box`,
    ).toBeLessThanOrEqual(0.75);
    expect(
      icon.glyphCenterDeltaY,
      `${icon.name} glyph must be centered in its SVG view box`,
    ).toBeLessThanOrEqual(0.75);
  }
}

async function expectThemeState(page, { mode, resolvedTheme }) {
  const expectedColor = resolvedTheme === "dark" ? "#1b1b1b" : "#ffffff";
  await expect(page.locator("html")).toHaveAttribute("data-theme", resolvedTheme);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    expectedColor,
  );
  await expect
    .poll(() =>
      page.evaluate((key) => {
        const settings = JSON.parse(localStorage.getItem(key));
        return {
          colorScheme: getComputedStyle(document.documentElement).colorScheme,
          themeMode: settings.themeMode,
        };
      }, SETTINGS_KEY),
    )
    .toEqual({ colorScheme: resolvedTheme, themeMode: mode });
}

async function representativeThemeStyles(page) {
  const appearance = page.locator("caffold-settings-appearance-page");
  const parts = {
    settings: await appearance.elementHandle(),
    themeSelection: await appearance
      .locator(".settings-theme-control label:has(input:checked) > span")
      .elementHandle(),
    code: await appearance.locator(".settings-code-preview").elementHandle(),
  };
  return page.evaluate(async (parts) => {
    await import("/assets/components/file-viewer/components/diff-viewer.js");

    const review = document.createElement("caffold-task-review");
    review.style.cssText =
      "position:fixed;inset:auto auto 0 -10000px;width:20rem;height:10rem";
    document.body.append(review);
    await review.updateComplete;

    const diff = document.createElement("caffold-diff-viewer");
    diff.style.cssText =
      "position:fixed;inset:auto auto 0 -10000px;width:20rem;height:10rem";
    document.body.append(diff);
    diff.diff = { diff: "@@ -1 +1 @@\n-old line\n+new line" };
    await diff.updateComplete;

    const colorPair = (element) => {
      const style = getComputedStyle(element);
      return `${style.color}|${style.backgroundColor}`;
    };
    const result = {
      settings: colorPair(parts.settings),
      themeSelection: colorPair(parts.themeSelection),
      reviewDanger: colorPair(review.shadowRoot.querySelector(".task-review-error")),
      code: colorPair(parts.code),
      diffAdded: colorPair(diff.shadowRoot.querySelector(".diff-row-added")),
      diffRemoved: colorPair(diff.shadowRoot.querySelector(".diff-row-removed")),
    };
    review.remove();
    diff.remove();
    return result;
  }, parts);
}

async function revealActionTarget(page, target) {
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
}
