import { expect, test } from "@playwright/test";
import {
  activateActionHint,
  activateActionHintIntoPopover,
  popoverActionHintDialog,
  enterActionHints,
  workspaceOcclusionTargets,
  workspaceTargets,
} from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { importPageModule } from "./support/page-modules.js";
import { routeHostFaces } from "./support/host-fonts.js";
import { focusLook, pointerHovers } from "./support/focus-look.js";
import { captureReviewScreenshot, mockAgentModels } from "./support/task-fixtures.js";
import { openCompletedTaskForReview } from "./support/task-review-test.js";
import { installTaskLoopFixture } from "./support/task-loop-fixture.js";

const LONG_DIRECTORY_NAME =
  "Caffold architecture decisions that outgrew a short directory name";
const LONG_NOTE_NAME =
  "Why the Notes store keeps one current copy of every Note and no history yet";

const TREE = {
  directories: [
    { id: "projects", parentId: null, name: "Projects", updatedAtMs: 1_000 },
    { id: "decisions", parentId: "projects", name: "Decisions", updatedAtMs: 1_000 },
    { id: "long", parentId: "projects", name: LONG_DIRECTORY_NAME, updatedAtMs: 1_000 },
  ],
  notes: [
    { id: "inbox", directoryId: null, name: "Inbox", updatedAtMs: 1_000 },
    { id: "storage", directoryId: "decisions", name: "Storage decision", updatedAtMs: 2_000 },
    { id: "history", directoryId: "long", name: LONG_NOTE_NAME, updatedAtMs: 3_000 },
    { id: "blank", directoryId: "decisions", name: "Blank", updatedAtMs: 4_000 },
  ],
};

// What `GET /api/notes` answers for one directory, or for the top of the tree
// when `directoryId` is "".
function treeLevel(tree, directoryId) {
  const holds = (parentId) => (parentId ?? "") === directoryId;
  return {
    directories: tree.directories
      .filter((directory) => holds(directory.parentId))
      .map((directory) => ({
        id: directory.id,
        name: directory.name,
        updatedAtMs: directory.updatedAtMs,
        directoryCount: tree.directories.filter((child) => child.parentId === directory.id).length,
        noteCount: tree.notes.filter((entry) => entry.directoryId === directory.id).length,
      })),
    notes: tree.notes
      .filter((entry) => holds(entry.directoryId))
      .map((entry) => ({ id: entry.id, name: entry.name, updatedAtMs: entry.updatedAtMs })),
  };
}

function treeLocation(directoryId) {
  const location = [];
  let directory = TREE.directories.find((entry) => entry.id === directoryId);
  while (directory) {
    location.unshift({ id: directory.id, name: directory.name });
    directory = TREE.directories.find((entry) => entry.id === directory.parentId);
  }
  return location;
}

function note(id, overrides = {}) {
  const summary = TREE.notes.find((entry) => entry.id === id);
  return {
    id,
    name: summary.name,
    content: `# ${summary.name}\n\nWritten by an agent.\n`,
    location: treeLocation(summary.directoryId),
    createdAtMs: 1_000,
    updatedAtMs: summary.updatedAtMs,
    createdBy: { taskId: "task-writer", state: "active", displayName: "Write storage notes" },
    updatedBy: { taskId: "task-writer", state: "active", displayName: "Write storage notes" },
    ...overrides,
  };
}

const NOTES = {
  inbox: note("inbox"),
  storage: note("storage", {
    content: "# Storage\n\nKeep **one** current copy.\n",
    updatedBy: { taskId: "task-gone", state: "deleted" },
  }),
  history: note("history", {
    content: `# ${LONG_NOTE_NAME}\n\n${"A long paragraph about the store. ".repeat(40)}\n`,
  }),
  blank: note("blank", { content: "" }),
};

// What the Lucide stub in browser-defaults draws for the icons Note details
// actions show.
const COPY_ICON = 'svg rect[width="14"]';
const CHECK_ICON = 'svg path[d="m20 6-11 11-5-5"]';
const TRIANGLE_ALERT_ICON = 'svg path[d="M12 9v4"]';
const DOWNLOAD_ICON = 'svg path[d="M12 15V3"]';

async function stubNotes(page, {
  tree = TREE,
  notes = NOTES,
  holdNote = null,
  failLevel = () => false,
} = {}) {
  const requests = { levels: [] };
  await page.route(/\/api\/notes(?:\?|$)/, (route) => {
    const directoryId = new URL(route.request().url()).searchParams.get("directoryId") ?? "";
    requests.levels.push(directoryId);
    if (failLevel(directoryId)) {
      return route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: { code: "internal", message: "Notes are unavailable." } }),
      });
    }
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(treeLevel(typeof tree === "function" ? tree() : tree, directoryId)),
    });
  });

  await page.route(/\/api\/notes\/[^/?]+(?:\?|$)/, async (route) => {
    const noteId = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop());
    if (holdNote?.noteId === noteId) {
      await holdNote.released;
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(notes[noteId]),
      }).catch(() => {});
      holdNote.answered();
      return;
    }
    const found = notes[noteId];
    if (!found) {
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "note_not_found", message: `No Note has the id \`${noteId}\`.` },
        }),
      });
    }
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(found) });
  });
  return requests;
}

function notesNavigator(page) {
  return page.locator("caffold-notes-navigator");
}

function primaryDocument(page) {
  return page.locator('caffold-note-document[data-note-side="primary"]');
}

function notesTitle(page) {
  return primaryDocument(page).locator(".notes-workspace-detail-header > h1");
}

function treeNames(page) {
  return notesNavigator(page).locator("button.file-tree-entry .file-tree-name");
}

function treeEntry(page, name) {
  const exactName = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  return notesNavigator(page).locator("button.file-tree-entry").filter({
    has: page.locator(".file-tree-name", { hasText: exactName }),
  });
}

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("Note details hides the changed-in row when the creating Task also made the last edit", { tag: "@all-viewports" }, async ({ page }) => {
  await page.goto("/settings/files");
  await importPageModule(page, "/assets/pages/(task-workspace)/notes/components/info.js");
  await page.evaluate(() => {
    const info = document.createElement("caffold-notes-info");
    info.id = "visibility-note-info";
    info.style.cssText = "position: fixed; top: 80px; right: 1rem;";
    document.body.append(info);
  });

  const info = page.locator("#visibility-note-info");
  for (const id of ["inbox", "storage", "inbox"]) {
    await info.evaluate((element, value) => { element.note = value; }, NOTES[id]);
    await info.getByRole("button", { name: "Note details" }).click();
    const changed = info.locator("[data-notes-info-changed-by]");
    if (id === "storage") {
      await expect(changed).toBeVisible();
      await expect(changed).toContainText("a deleted task");
    } else {
      await expect(changed).toHaveCSS("display", "none");
      await expect(changed.getByText("Changed in", { exact: true })).toBeHidden();
    }
    await page.keyboard.press("Escape");
  }
});

test("Note details keeps a wrapped directory line's icon on its first line", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/settings/files");
  await importPageModule(page, "/assets/pages/(task-workspace)/notes/components/info.js");
  await page.evaluate(() => {
    const info = document.createElement("caffold-notes-info");
    info.id = "wrapped-note-info";
    info.style.cssText = "position: fixed; top: 80px; right: 1rem;";
    document.body.append(info);
  });

  const info = page.locator("#wrapped-note-info");
  await info.evaluate((element, value) => { element.note = value; }, {
    ...NOTES.history,
    location: [
      { id: "projects", name: "Projects" },
      { id: "long", name: LONG_DIRECTORY_NAME },
      { id: "longer", name: LONG_DIRECTORY_NAME },
    ],
  });
  await info.getByRole("button", { name: "Note details" }).click();
  const location = info.locator(".notes-info-location");
  await expect(location).toBeVisible();

  const layout = await location.evaluate((line) => {
    const words = line.querySelector(":scope > span:not(.sr-only)");
    const range = document.createRange();
    range.selectNodeContents(words);
    const lines = [...range.getClientRects()].filter(({ width, height }) => width > 0 && height > 0);
    const icon = line.querySelector(".notes-info-location-icon").getBoundingClientRect();
    return {
      lines: new Set(lines.map(({ top }) => Math.round(top))).size,
      offFirstLine: Math.abs(icon.top + icon.height / 2 - (lines[0].top + lines[0].height / 2)),
    };
  });
  expect(layout.lines).toBeGreaterThan(1);
  expect(layout.offFirstLine).toBeLessThanOrEqual(1);
});

test("Note details keeps compact paint, touch targets and native keyboard disclosure across Interface scales", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await stubNotes(page);
  await page.goto("/notes/storage");
  const button = primaryDocument(page).getByRole("button", { name: "Note details" });
  const popover = primaryDocument(page).locator(".notes-info-popover");
  await expect(button).toBeVisible();
  const settingsModule = await importPageModule(page, "/assets/settings.js");

  for (const scale of [90, 120]) {
    await settingsModule.evaluate((settings, value) => {
      settings.setAppearanceRangeSetting("interfaceScalePercent", value);
    }, scale);
    const metrics = await button.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const root = getComputedStyle(document.documentElement);
      const surface = getComputedStyle(element, "::before");
      return {
        width: rect.width,
        height: rect.height,
        visual: rect.height - parseFloat(surface.top) - parseFloat(surface.bottom),
        expectedVisual: parseFloat(root.fontSize) * 1.875,
        floor: parseFloat(root.getPropertyValue("--interface-target-floor")),
        border: surface.borderTopWidth,
      };
    });
    expect(metrics.width).toBeCloseTo(metrics.height, 1);
    expect(metrics.height).toBeCloseTo(Math.max(metrics.expectedVisual, metrics.floor), 1);
    expect(metrics.visual).toBeCloseTo(metrics.expectedVisual, 1);
    expect(metrics.border).toBe("1px");
  }

  await page.mouse.move(0, 0);
  const idle = await button.evaluate((element) => getComputedStyle(element, "::before").backgroundColor);
  await button.focus();
  await expect(button).toBeFocused();
  expect(await button.evaluate((element) => getComputedStyle(element, "::before").backgroundColor)).not.toBe(idle);

  await button.press("Enter");
  await expect(popover).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(button).toBeFocused();
  await captureReviewScreenshot(page, testInfo, "notes-compact-button");
});

test("opening the Notes tab reads the server's empty store", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/");
  const navigation = page.locator("caffold-task-workspace-navigation");
  const notes = navigation.getByRole("button", { name: "Notes", exact: true });

  await notes.click();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(notes).toHaveAttribute("aria-current", "");

  await expect(notesNavigator(page).locator(".notes-navigator-message"))
    .toHaveText("No notes yet. Ask an agent in a Task to save one.");
  await expect(notesNavigator(page).locator("caffold-file-tree")).toBeHidden();
  await expect(primaryDocument(page).locator(".notes-workspace-status")).toBeHidden();
});

test("the tree opens one directory at a time, directories first, beside the open Note and who wrote it", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}, testInfo) => {
  const requests = await stubNotes(page);
  await page.goto("/notes");

  await expect(primaryDocument(page).locator(".notes-workspace-message"))
    .toHaveText("Choose a note to read it.");
  await expect(treeNames(page)).toHaveText(["Projects", "Inbox"]);
  expect(requests.levels).toEqual([""]);

  await treeEntry(page, "Projects").click();
  await expect(treeNames(page)).toHaveText([
    "Projects",
    LONG_DIRECTORY_NAME,
    "Decisions",
    "Inbox",
  ]);
  await treeEntry(page, "Decisions").click();
  await expect(treeNames(page)).toHaveText([
    "Projects",
    LONG_DIRECTORY_NAME,
    "Decisions",
    "Blank",
    "Storage decision",
    "Inbox",
  ]);
  expect(requests.levels).toEqual(["", "projects", "decisions"]);

  await activateActionHint(page, "Open Storage decision");
  await expect(page).toHaveURL(/\/notes\/storage$/);
  const workspace = primaryDocument(page);
  await expect(notesTitle(page)).toHaveText("Storage decision");
  await expect(workspace.locator(".notes-workspace-location")).toHaveText("Projects / Decisions");
  await expect(workspace.locator("caffold-markdown-preview strong")).toHaveText("one");
  await expect(treeEntry(page, "Storage decision")).toHaveAttribute("aria-current", "true");

  const detailsButton = workspace.getByRole("button", { name: "Note details" });
  await detailsButton.click();
  const details = workspace.locator(".notes-info-popover");
  await expect(details).toBeVisible();
  await expect(details.locator("dl > div:not([hidden]) > dt")).toHaveText([
    "Updated",
    "Created",
    "Created in",
    "Changed in",
  ]);
  expect(await details.locator("time").evaluateAll((times) => times.map((time) => time.dateTime)))
    .toEqual([new Date(2_000).toISOString(), new Date(1_000).toISOString()]);
  const writerLink = details.getByRole("link", { name: "Write storage notes" });
  await expect(writerLink).toHaveAttribute("href", "/tasks/task-writer");

  await page.mouse.move(0, 0);
  await writerLink.evaluate((element) => element.blur());
  const resting = await focusLook(writerLink);
  await writerLink.hover();
  const hovered = await focusLook(writerLink);
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift");
  await writerLink.evaluate((element) => element.focus());
  expect(await writerLink.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  const focused = await focusLook(writerLink);
  expect(focused).not.toEqual(resting);
  expect(hovered).toEqual(await pointerHovers(page) ? focused : resting);

  await expect(details.locator("dl > div:not([hidden]) > dd").last()).toHaveText("a deleted task");
  await captureReviewScreenshot(page, testInfo, "notes-open-note");
  await detailsButton.click();
  await expect(details).toBeHidden();

  await treeEntry(page, LONG_DIRECTORY_NAME).click();
  await treeEntry(page, LONG_NOTE_NAME).click();
  await expect(page).toHaveURL(/\/notes\/history$/);
  const title = notesTitle(page);
  await expect(title).toHaveText(LONG_NOTE_NAME);
  await expect(title).toHaveAttribute("title", LONG_NOTE_NAME);

  const bottom = (locator) => locator.evaluate((element) => element.getBoundingClientRect().bottom);
  const headers = {
    navigator: await bottom(notesNavigator(page).locator(".notes-navigator-header")),
    notes: await bottom(primaryDocument(page).locator(".notes-workspace-detail-header")),
  };
  expect(headers.notes).toBe(headers.navigator);
  await captureReviewScreenshot(page, testInfo, "notes-long-names");
});

test("joins Arabic Notes tree guides to their folders beside an open Note", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await stubNotes(page);
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  await page.goto("/notes/history");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(notesTitle(page)).toHaveText(LONG_NOTE_NAME);
  const folder = treeEntry(page, LONG_DIRECTORY_NAME);
  const entry = treeEntry(page, LONG_NOTE_NAME);
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await expect(entry).toHaveAttribute("aria-current", "true");

  const folderIcon = await folder.locator(".file-tree-icon").boundingBox();
  const noteIcon = await entry.locator(".file-tree-icon").boundingBox();
  const branch = await entry.locator(".file-tree-guides").evaluate((element) => {
    const right = element.getBoundingClientRect().right;
    const stem = getComputedStyle(element, "::before");
    const elbow = getComputedStyle(element, "::after");
    const stemStart = right - Number.parseFloat(stem.insetInlineStart);
    const elbowStart = right - Number.parseFloat(elbow.insetInlineStart);
    return { stemStart, elbowStart, elbowEnd: elbowStart - Number.parseFloat(elbow.width) };
  });
  expect(branch.stemStart).toBeCloseTo(folderIcon.x + folderIcon.width / 2, 0);
  expect(branch.elbowStart).toBeCloseTo(branch.stemStart - 1, 0);
  expect(branch.elbowEnd).toBeGreaterThan(noteIcon.x + noteIcon.width / 2);
  expect(branch.elbowEnd).toBeLessThan(noteIcon.x + noteIcon.width);
  await captureReviewScreenshot(page, testInfo, "rtl-notes-tree");
});

test("a Note links to its bot author and the Task that edited it", { tag: "@server-steady" }, async ({ page }) => {
  await stubNotes(page, {
    notes: {
      ...NOTES,
      inbox: note("inbox", {
        createdBy: { taskId: "bot-conversation", state: "active", botId: "bot-author", displayName: "📡 Release checks" },
      }),
    },
  });
  await page.goto("/notes/inbox");
  const workspace = primaryDocument(page);
  await workspace.getByRole("button", { name: "Note details" }).click();
  const details = workspace.locator(".notes-info-popover");
  await expect(details.getByRole("link", { name: "📡 Release checks" })).toHaveAttribute("href", "/bots/bot-author");
  await expect(details.getByRole("link", { name: "Write storage notes" })).toHaveAttribute("href", "/tasks/task-writer");
});

test("an archived Task that wrote a Note is named without a link", { tag: "@server-steady" }, async ({
  page,
}) => {
  await stubNotes(page, {
    notes: {
      ...NOTES,
      inbox: note("inbox", {
        createdBy: { taskId: "task-archived", state: "archived", displayName: "Draft the inbox" },
      }),
    },
  });
  await page.goto("/notes/inbox");
  await expect(notesTitle(page)).toHaveText("Inbox");

  const workspace = primaryDocument(page);
  await workspace.getByRole("button", { name: "Note details" }).click();
  const details = workspace.locator(".notes-info-popover");
  await expect(details.locator("dl > div:not([hidden]) > dd").nth(2))
    .toHaveText("Draft the inbox (archived)");
  await expect(details.locator("dl").getByRole("link")).toHaveText(["Write storage notes"]);
});

test("Action Hints open Note details and continue inside them until Escape closes them", { tag: "@server-steady" }, async ({
  page,
}) => {
  await stubNotes(page);
  await page.goto("/notes/storage");
  await expect(notesTitle(page)).toHaveText("Storage decision");

  await activateActionHintIntoPopover(page, "Note details");
  const details = primaryDocument(page).locator(".notes-info-popover");
  await expect(details).toBeVisible();
  const hint = popoverActionHintDialog(page);
  await expect(hint.getByRole("button", { name: / — Write storage notes$/ })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await expect(details).toBeHidden();
});

test("Note details copies the Note's path and its Markdown, shows how each copy went by its icon, and has no Markdown to copy for an empty Note", { tag: "@server-steady" }, async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await stubNotes(page);
  await page.goto("/notes/storage");
  await expect(notesTitle(page)).toHaveText("Storage decision");
  // Feedback lasts 1.8 seconds; the paused clock keeps it until the test moves on.
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));
  const clipboardText = () => page.evaluate(() => navigator.clipboard.readText());

  const workspace = primaryDocument(page);
  const detailsButton = workspace.getByRole("button", { name: "Note details" });
  await detailsButton.click();
  const details = workspace.locator(".notes-info-popover");
  const copyPath = details.locator("caffold-notes-info-copy-path > button");
  const copyMarkdown = details.locator("caffold-notes-info-copy-markdown > button");
  const copyPathLabel = copyPath.locator(".notes-info-copy-path-label");
  const copyMarkdownLabel = copyMarkdown.locator(".notes-info-copy-markdown-label");
  await expect(copyPathLabel).toHaveText("Copy path");
  await expect(copyMarkdownLabel).toHaveText("Copy Markdown");
  await expect(copyPath.locator(".notes-info-copy-path-description")).toHaveText(
    "Copies its folders, name, and id, for an agent.",
  );
  await expect(copyMarkdown.locator(".notes-info-copy-markdown-description")).toHaveText(
    "Copies its content as Markdown.",
  );
  await expect(copyPath.locator(COPY_ICON)).toHaveCount(1);
  await expect(copyMarkdown.locator(COPY_ICON)).toHaveCount(1);

  await copyPath.click();
  await expect(copyPathLabel).toHaveText("Copied");
  await expect(copyPath.locator(CHECK_ICON)).toHaveCount(1);
  await expect(details.locator('caffold-notes-info-copy-path > [role="status"]')).toHaveText("Copied");
  await expect(details).toBeVisible();
  await expect.poll(clipboardText).toBe("Projects / Decisions / Storage decision (note id: storage)");
  await page.clock.fastForward(1_800);
  await expect(copyPathLabel).toHaveText("Copy path");
  await expect(copyPath.locator(COPY_ICON)).toHaveCount(1);

  await copyMarkdown.click();
  await expect(copyMarkdownLabel).toHaveText("Copied");
  await expect(copyMarkdown.locator(CHECK_ICON)).toHaveCount(1);
  await expect.poll(clipboardText).toBe("# Storage\n\nKeep **one** current copy.\n");
  await page.clock.fastForward(1_800);

  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("denied"));
  });
  await copyMarkdown.click();
  await expect(copyMarkdownLabel).toHaveText("Copy failed — retry");
  await expect(copyMarkdown.locator(TRIANGLE_ALERT_ICON)).toHaveCount(1);

  await treeEntry(page, "Blank").click();
  await expect(notesTitle(page)).toHaveText("Blank");
  await expect(details).toBeHidden();
  await detailsButton.click();
  await expect(copyMarkdownLabel).toHaveText("Copy Markdown");
  await expect(copyMarkdown).toBeDisabled();
  await expect(copyPath).toBeEnabled();
});

test("Note details downloads the Note from its address without leaving the page, and has nothing to download for an empty Note", { tag: "@server-steady" }, async ({
  page,
}) => {
  await stubNotes(page);
  await page.goto("/notes/storage");
  await expect(notesTitle(page)).toHaveText("Storage decision");

  const workspace = primaryDocument(page);
  const detailsButton = workspace.getByRole("button", { name: "Note details" });
  await detailsButton.click();
  const details = workspace.locator(".notes-info-popover");
  const download = details.locator("caffold-notes-info-download > a");
  await expect(download.locator(".notes-info-download-label")).toHaveText("Download");
  await expect(download.locator(".notes-info-download-description")).toHaveText(
    "Saves its Markdown as a file.",
  );
  await expect(download.locator(DOWNLOAD_ICON)).toHaveCount(1);
  await expect(download).toHaveAttribute("href", "/api/notes/storage/download");

  // A link download bypasses page routes and the test server holds no Notes,
  // so the server's Rust tests own what the file holds and what it is named.
  const saving = page.waitForEvent("download");
  await download.click();
  expect(new URL((await saving).url()).pathname).toBe("/api/notes/storage/download");
  await expect(page).toHaveURL(/\/notes\/storage$/);
  await expect(details).toBeVisible();

  await treeEntry(page, "Blank").click();
  await expect(notesTitle(page)).toHaveText("Blank");
  await detailsButton.click();
  await expect(download).toHaveAttribute("aria-disabled", "true");
  await expect(download).not.toHaveAttribute("href");
});

test("Action Hints download the Note from inside Note details", { tag: "@server-steady" }, async ({
  page,
}) => {
  await stubNotes(page);
  await page.goto("/notes/storage");
  await expect(notesTitle(page)).toHaveText("Storage decision");

  await activateActionHintIntoPopover(page, "Note details");
  const code = await popoverActionHintDialog(page)
    .getByRole("button", { name: / — Download$/ })
    .getAttribute("data-action-hint-code");
  expect(code).toMatch(/^[A-Z]+$/);
  const saving = page.waitForEvent("download");
  await page.keyboard.type(code.toLowerCase());

  expect(new URL((await saving).url()).pathname).toBe("/api/notes/storage/download");
});

test("Action Hints copy the Note path from inside Note details", { tag: "@server-steady" }, async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await stubNotes(page);
  await page.goto("/notes/storage");
  await expect(notesTitle(page)).toHaveText("Storage decision");

  await activateActionHintIntoPopover(page, "Note details");
  // Paused only now: a paused clock also holds the frame the session waits
  // for before it continues into the popover.
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));
  const hint = popoverActionHintDialog(page);
  await expect(hint.getByRole("button", { name: / — Copy Markdown$/ })).toBeVisible();
  const code = await hint.getByRole("button", { name: / — Copy path$/ })
    .getAttribute("data-action-hint-code");
  expect(code).toMatch(/^[A-Z]+$/);
  await page.keyboard.type(code.toLowerCase());

  const details = primaryDocument(page).locator(".notes-info-popover");
  await expect(details.locator(".notes-info-copy-path-label")).toHaveText("Copied");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("Projects / Decisions / Storage decision (note id: storage)");
});

test("Note details draws its popover, name, folder line, facts, and actions as Task details draws its own", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const popoverLook = (popover) => popover.evaluate((element) => {
    const style = getComputedStyle(element);
    return [
      Math.round(element.getBoundingClientRect().width),
      style.padding,
      style.borderRadius,
      style.borderTopWidth,
      style.boxShadow,
      style.maxHeight,
    ];
  });

  const typeLook = (node) => node.evaluate((element) => {
    const style = getComputedStyle(element);
    return [style.fontSize, style.fontWeight, style.lineHeight];
  });

  // Where a line's icon sits in the popover, and how tall its line is.
  const lineLook = async (icon, line, popover) => icon.evaluate((element, [lineElement, popoverElement]) => {
    const box = element.getBoundingClientRect();
    const origin = popoverElement.getBoundingClientRect();
    return [
      Math.round(box.left - origin.left - popoverElement.clientLeft),
      Math.round(box.width),
      Math.round(lineElement.getBoundingClientRect().height),
    ];
  }, [await line.elementHandle(), await popover.elementHandle()]);

  // A row's reach past the popover's content, its type, and where its icon,
  // label, and description sit in it.
  const rowLook = async (row, popover) => row.evaluate((element, popoverElement) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const [icon, label, description] = [...element.children];
    const at = (part) => {
      const partBox = part.getBoundingClientRect();
      return [Math.round(partBox.left - box.left), Math.round(partBox.top - box.top)];
    };
    return {
      reach: Math.round(box.width - popoverElement.clientWidth),
      type: [style.padding, style.borderRadius, style.fontSize, style.lineHeight],
      parts: [at(icon), at(label), at(description)],
      icon: [
        Math.round(icon.getBoundingClientRect().width),
        Math.round(icon.getBoundingClientRect().height),
      ],
      description: getComputedStyle(description).color,
    };
  }, await popover.elementHandle());

  await mockAgentModels(page);
  await openCompletedTaskForReview(page);
  await page.locator("caffold-task-detail-info .task-detail-info-button").click();
  const taskPopover = page.locator("caffold-task-detail-info .task-detail-popover");
  const taskLocation = taskPopover.locator(".task-detail-location");
  const task = {
    popover: await popoverLook(taskPopover),
    name: await typeLook(taskPopover.locator(".task-detail-popover-title")),
    location: await lineLook(
      taskLocation.locator(".task-detail-location-icon").first(),
      taskLocation,
      taskPopover,
    ),
    row: await rowLook(taskPopover.locator('[data-task-info-action="archive"]'), taskPopover),
  };
  await page.keyboard.press("Escape");

  await stubNotes(page);
  await page.goto("/notes/storage");
  await expect(notesTitle(page)).toHaveText("Storage decision");
  const workspace = primaryDocument(page);
  await workspace.getByRole("button", { name: "Note details" }).click();
  const popover = workspace.locator(".notes-info-popover");
  await expect(popover.locator(".notes-info-name")).toHaveText("Storage decision");
  const location = popover.locator(".notes-info-location");
  await expect(location).toHaveText("Projects / Decisions");
  expect({
    popover: await popoverLook(popover),
    name: await typeLook(popover.locator(".notes-info-name")),
    location: await lineLook(location.locator(".notes-info-location-icon"), location, popover),
  }).toEqual({ popover: task.popover, name: task.name, location: task.location });
  for (const row of [
    ".notes-info-copy-path-button",
    ".notes-info-copy-markdown-button",
    ".notes-info-download-link",
  ]) {
    expect(await rowLook(popover.locator(row), popover), row).toEqual(task.row);
  }

  // Each fact's value starts on its name's line, where the longest name ends.
  const facts = await popover.locator(".notes-info-facts").evaluate((list) => {
    const shown = (node) => node.getClientRects().length > 0;
    const names = [...list.querySelectorAll("dt")].filter(shown).map((name) => name.getBoundingClientRect());
    const values = [...list.querySelectorAll("dd")].filter(shown).map((value) => value.getBoundingClientRect());
    const widest = Math.max(...names.map((name) => name.right));
    return {
      count: values.length,
      starts: new Set(values.map((value) => Math.round(value.left))).size,
      besideNames: values.every((value, index) =>
        value.left >= widest && Math.abs(value.top - names[index].top) < 1),
    };
  });
  expect(facts).toEqual({ count: 4, starts: 1, besideNames: true });
});

test("a Note address opens the directories that hold it", { tag: "@server-steady" }, async ({
  page,
}) => {
  await stubNotes(page);
  await page.goto("/notes/storage");

  await expect(notesTitle(page)).toHaveText("Storage decision");
  await expect(treeNames(page)).toHaveText([
    "Projects",
    LONG_DIRECTORY_NAME,
    "Decisions",
    "Blank",
    "Storage decision",
    "Inbox",
  ]);
  await expect(treeEntry(page, "Storage decision")).toHaveAttribute("aria-current", "true");
});

test("a directory that fails to load says so and loads again when it is opened again", { tag: "@server-changes" }, async ({
  page,
}) => {
  let failures = 1;
  await stubNotes(page, {
    failLevel: (directoryId) => directoryId === "projects" && failures-- > 0,
  });
  await page.goto("/notes");

  await treeEntry(page, "Projects").click();
  await expect(notesNavigator(page).locator("li.file-tree-status.is-error"))
    .toHaveText("Notes are unavailable.");
  await treeEntry(page, "Projects").click();
  await expect(treeNames(page)).toHaveText(["Projects", "Inbox"]);

  const reread = page.waitForRequest((request) =>
    new URL(request.url()).searchParams.get("directoryId") === "projects");
  await treeEntry(page, "Projects").click();
  await reread;
  await expect(treeNames(page)).toHaveText([
    "Projects",
    LONG_DIRECTORY_NAME,
    "Decisions",
    "Inbox",
  ]);
  await expect(notesNavigator(page).locator("li.file-tree-status")).toHaveCount(0);
});

test("the top of the tree says it is loading or could not load, and a failed reread keeps the tree", { tag: "@server-changes" }, async ({
  page,
}) => {
  let failTop = true;
  await stubNotes(page, { failLevel: (directoryId) => directoryId === "" && failTop });
  let releaseTop;
  const topHeld = new Promise((resolve) => {
    releaseTop = resolve;
  });
  let holdTop = true;
  await page.route(/\/api\/notes(?:\?|$)/, async (route) => {
    const directoryId = new URL(route.request().url()).searchParams.get("directoryId") ?? "";
    if (directoryId === "" && holdTop) {
      holdTop = false;
      await topHeld;
    }
    await route.fallback();
  });
  await page.goto("/notes");

  const status = notesNavigator(page).locator(".notes-navigator-status");
  const message = status.locator(".notes-navigator-message");
  const retry = status.getByRole("button", { name: "Retry", exact: true });
  const tree = notesNavigator(page).locator("caffold-file-tree");
  await expect(message.locator("caffold-loading-text")).toHaveText("Loading notes…");
  await expect(retry).toBeHidden();
  await expect(tree).toBeHidden();

  releaseTop();
  await expect(message).toHaveText("Notes are unavailable.");
  await expect(status).toHaveAttribute("data-state", "failed");
  await expect(tree).toBeHidden();
  await expect.poll(() => workspaceTargets(page, "notes:navigator:"))
    .toContainEqual(["retry", "Retry loading notes"]);

  failTop = false;
  await retry.click();
  await expect(treeNames(page)).toHaveText(["Projects", "Inbox"]);
  await expect(status).toBeHidden();

  failTop = true;
  await page.locator("caffold-notes-workspace").evaluate((notes) => notes.reload());
  await expect(message).toHaveText("Notes are unavailable.");
  await expect(retry).toBeVisible();
  await expect(treeNames(page)).toHaveText(["Projects", "Inbox"]);
});

test("the Note header measures the same as the Settings header it follows", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await stubNotes(page);
  const headerGeometry = (header) => header.evaluate((header) => {
    const box = (element) => {
      const rect = element.getBoundingClientRect();
      return rect.width === 0
        ? null
        : { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
    };
    const title = header.querySelector(":scope > h1").getBoundingClientRect();
    return {
      header: box(header),
      back: box(header.querySelector(":scope > button")),
      titleLeft: title.left,
      titleCenter: title.top + title.height / 2,
    };
  });

  await page.goto("/settings/appearance");
  await expect(page.locator("caffold-settings-workspace .settings-workspace-detail-header")).toBeVisible();
  const settings = await headerGeometry(page.locator("caffold-settings-workspace .settings-workspace-detail-header"));

  await page.goto("/notes/inbox");
  await expect(notesTitle(page)).toHaveText("Inbox");
  const notes = await headerGeometry(primaryDocument(page).locator(".notes-workspace-detail-header"));

  expect(notes).toEqual(settings);
});

test("the Note details button sits where the Task details button does", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const buttonGeometry = async (button, { header, title }) => button.evaluate((element, [headerElement, titleElement]) => {
    const round = (value) => Math.round(value * 100) / 100;
    const headerBox = headerElement.getBoundingClientRect();
    const titleBox = titleElement.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return {
      width: round(box.width),
      height: round(box.height),
      rightGap: round(headerBox.right - box.right),
      offsetFromTitleCenter: round(
        box.top + box.height / 2 - (titleBox.top + titleBox.height / 2),
      ),
    };
  }, [await header.elementHandle(), await title.elementHandle()]);

  await mockAgentModels(page);
  await openCompletedTaskForReview(page);
  const taskButton = page.locator("caffold-task-detail-info .task-detail-info-button");
  await expect(taskButton).toBeVisible();
  const task = await buttonGeometry(taskButton, {
    header: page.locator("caffold-detail-layout .detail-layout-summary").first(),
    title: page.locator(".task-detail-heading > h2"),
  });

  await stubNotes(page);
  await page.goto("/notes/inbox");
  await expect(notesTitle(page)).toHaveText("Inbox");
  const notesButton = primaryDocument(page).getByRole("button", { name: "Note details" });
  await expect(notesButton).toBeVisible();
  const notes = await buttonGeometry(notesButton, {
    header: primaryDocument(page).locator(".notes-workspace-detail-header"),
    title: primaryDocument(page).locator(".notes-workspace-detail-header > h1"),
  });

  // A phone gives the Task's buttons a row under its title, while the Note's
  // stays centered on its own.
  const { offsetFromTitleCenter: notesOffset, ...notesPlace } = notes;
  const { offsetFromTitleCenter: taskOffset, ...taskPlace } = task;
  expect(notesPlace).toEqual(taskPlace);
  if (testInfo.project.name === "phone") {
    expect(notesOffset).toBeCloseTo(0, 1);
  } else {
    expect(notesOffset).toBe(taskOffset);
  }
});

test("stands a phone's Notes on the edge line, with this host's meerkat over the tree and Back in its place on a Note", { tag: "@phone" }, async ({
  page,
}) => {
  await stubNotes(page);
  const box = (locator) => locator.evaluate((element) => element.getBoundingClientRect().toJSON());

  const textLeft = (locator) =>
    locator.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().left;
    });
  const width = page.viewportSize().width;

  await page.goto("/notes/storage");
  await expect(notesTitle(page)).toHaveText("Storage decision");
  const note = primaryDocument(page);
  // Note details ends its icon on the edge line, as Task details does, and
  // Back starts its icon there.
  const end = width - (await box(note.getByRole("button", { name: "Note details" }).locator("svg"))).right;
  const back = note.getByRole("button", { name: "Back to notes" });
  const line = (await box(back.locator("svg"))).left;
  expect(line).toBeCloseTo(end, 1);
  const titleLine = await textLeft(notesTitle(page));
  const noteHeader = await box(note.locator(".notes-workspace-detail-header"));

  // The tree's header is as tall, its meerkat stands where Back does on the
  // header's bottom edge, and the title starts where the Note's did. The
  // tree's top-level icons start on the line.
  await back.click();
  const header = notesNavigator(page).locator(".notes-navigator-header");
  const mark = header.locator("caffold-server-mark");
  await expect(mark).toBeVisible();
  const headerBox = await box(header);
  const markBox = await box(mark);
  expect(headerBox.height).toBeCloseTo(noteHeader.height, 1);
  expect(markBox.left).toBeCloseTo(line, 1);
  expect(markBox.bottom).toBeCloseTo(headerBox.bottom, 1);
  expect(await textLeft(header.locator(".notes-navigator-title"))).toBeCloseTo(titleLine, 1);
  for (const name of ["Projects", "Inbox"]) {
    expect((await box(treeEntry(page, name).locator("svg").first())).left).toBeCloseTo(line, 1);
  }
});

test("a phone shows the tree, then one Note, and Back returns to the tree", { tag: "@phone" }, async ({
  page,
}, testInfo) => {
  await stubNotes(page);
  await page.goto("/notes");

  const masterPane = page.locator(".task-workspace-master-pane");
  const detailPane = page.locator(".task-workspace-detail-pane");
  const navigation = page.locator("caffold-task-workspace-navigation");
  await expect(masterPane).toBeVisible();
  await expect(detailPane).toBeHidden();
  const treeNavigationBox = await navigation.boundingBox();
  await treeEntry(page, "Inbox").click();

  await expect(page).toHaveURL(/\/notes\/inbox$/);
  await expect(masterPane).toBeHidden();
  await expect(detailPane).toBeVisible();
  await expect(notesTitle(page)).toHaveText("Inbox");
  await expect(navigation).toBeVisible();
  const noteNavigationBox = await navigation.boundingBox();
  expect(noteNavigationBox).toEqual(treeNavigationBox);
  const detailBox = await detailPane.boundingBox();
  expect(detailBox.y + detailBox.height)
    .toBeGreaterThan(noteNavigationBox.y + noteNavigationBox.height);
  // The Note scrolls clear of the tabs that float over it.
  expect(await primaryDocument(page).locator("caffold-markdown-preview")
    .evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingBottom)))
    .toBeGreaterThan(detailBox.y + detailBox.height - noteNavigationBox.y);

  // Back draws its icon alone, as Note details does.
  const squares = await Promise.all(
    ["Back to notes", "Note details"].map((name) =>
      primaryDocument(page).getByRole("button", { name }).evaluate((button) => {
        const before = getComputedStyle(button, "::before");
        const after = getComputedStyle(button, "::after");
        const square = before.content === "none" ? after : before;
        return [square.borderTopColor, square.backgroundColor];
      })),
  );
  expect(squares).toEqual([
    ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"],
    ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"],
  ]);
  await captureReviewScreenshot(page, testInfo, "notes-phone-note");

  await primaryDocument(page).getByRole("button", { name: "Back to notes" }).click();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(masterPane).toBeVisible();
  await expect(detailPane).toBeHidden();

  // Rewound rather than stacked: the Note it left is ahead of here, not behind.
  await page.goForward();
  await expect(page).toHaveURL(/\/notes\/inbox$/);
});

test("opens a Note by address with the tree it sits under beneath it", { tag: "@phone" }, async ({
  page,
}) => {
  await stubNotes(page);
  await page.goto("/notes/inbox");
  await expect(notesTitle(page)).toHaveText("Inbox");

  // The tree goes into history under the Note, so leaving the Note rewinds
  // into that entry instead of taking the Note's own.
  await primaryDocument(page).getByRole("button", { name: "Back to notes" }).click();
  await expect(page).toHaveURL(/\/notes$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/notes\/inbox$/);
  await expect(notesTitle(page)).toHaveText("Inbox");
});

test("a phone spreads Note details across the screen under its Info button, as Task details does under its own", { tag: "@phone" }, async ({
  page,
}, testInfo) => {
  const popoverPlacement = async (popover, anchor) => popover.evaluate((element, anchorElement) => {
    const anchor = anchorElement.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return {
      left: box.left,
      rightGap: document.documentElement.clientWidth - box.right,
      gapBelowAnchor: box.top - anchor.bottom,
    };
  }, await anchor.elementHandle());

  await mockAgentModels(page);
  await openCompletedTaskForReview(page);
  await page.locator("caffold-task-detail-info .task-detail-info-button").click();
  const taskDetails = page.locator(".task-detail-popover");
  await expect(taskDetails).toBeVisible();
  const task = await popoverPlacement(taskDetails, page.locator("caffold-task-detail-info .task-detail-info-button"));

  await stubNotes(page);
  await page.goto("/notes/storage");
  await expect(notesTitle(page)).toHaveText("Storage decision");
  const workspace = primaryDocument(page);
  await workspace.getByRole("button", { name: "Note details" }).click();
  const noteDetails = workspace.locator(".notes-info-popover");
  await expect(noteDetails).toBeVisible();
  const notes = await popoverPlacement(
    noteDetails,
    workspace.getByRole("button", { name: "Note details" }),
  );

  // A phone keeps each Note detail's value beside its name, on its first line.
  const valueBesideName = await noteDetails.evaluate((element) => {
    const name = element.querySelector("dt").getBoundingClientRect();
    const value = element.querySelector("dd").getBoundingClientRect();
    return value.left >= name.right && Math.abs(value.top - name.top) < 1;
  });

  expect(notes).toEqual(task);
  expect(valueBesideName).toBe(true);
  await captureReviewScreenshot(page, testInfo, "notes-phone-details");
});

test("choosing the Notes tab again brings the tree back to the top", { tag: "@phone" }, async ({
  page,
}) => {
  await stubNotes(page, {
    tree: {
      directories: [],
      notes: Array.from({ length: 40 }, (_, index) => ({
        id: `note-${index}`,
        directoryId: null,
        name: `Note ${String(index).padStart(2, "0")}`,
        updatedAtMs: 1_000,
      })),
    },
  });
  await page.goto("/notes");

  const scroller = notesNavigator(page).locator(
    ":scope > caffold-file-tree > .file-tree-scroll",
  );
  await expect(treeEntry(page, "Note 39")).toBeAttached();
  const bottom = await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  });
  expect(bottom).toBeGreaterThan(0);

  await page
    .locator('caffold-task-workspace-navigation button[data-workspace-mode="notes"]')
    .click();

  await expect.poll(() => scroller.evaluate((element) => element.scrollTop))
    .toBe(0);
  await expect(page).toHaveURL(/\/notes$/);
});

test("choosing the Notes tab again over an open Note returns to the tree on a phone and keeps the Note elsewhere", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  await stubNotes(page, {
    tree: {
      directories: TREE.directories,
      notes: [
        ...TREE.notes,
        ...Array.from({ length: 40 }, (_, index) => ({
          id: `note-${index}`,
          directoryId: null,
          name: `Note ${String(index).padStart(2, "0")}`,
          updatedAtMs: 1_000,
        })),
      ],
    },
  });

  await page.goto("/notes");
  await treeEntry(page, "Inbox").click();
  await expect(page).toHaveURL(/\/notes\/inbox$/);
  await expect(notesTitle(page)).toHaveText("Inbox");
  const notesTab = page.locator(
    'caffold-task-workspace-navigation button[data-workspace-mode="notes"]',
  );

  if (testInfo.project.name === "phone") {
    await notesTab.click();
    await expect(page).toHaveURL(/\/notes$/);
    await expect(notesNavigator(page)).toBeVisible();
    // It goes where Back to notes goes, so the Note is ahead of here.
    await page.goForward();
    await expect(page).toHaveURL(/\/notes\/inbox$/);
    await expect(notesTitle(page)).toHaveText("Inbox");
  } else {
    const scroller = notesNavigator(page).locator(
      ":scope > caffold-file-tree > .file-tree-scroll",
    );
    await expect(treeEntry(page, "Note 39")).toBeAttached();
    const bottom = await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    expect(bottom).toBeGreaterThan(0);
    await notesTab.click();
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBe(0);
    await expect(page).toHaveURL(/\/notes\/inbox$/);
    await expect(notesTitle(page)).toHaveText("Inbox");
  }
});

test("choosing the Notes tab again over a pair returns to the tree on a phone and requests nothing beside the pair", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  await stubNotes(page);
  await page.goto("/notes/storage?beside=inbox");
  await expect(documentPane(page, "primary").locator("caffold-markdown-preview h1")).toHaveText("Storage");
  await page.evaluate(() => {
    window.__workspaceRouteRequests = [];
    for (const name of ["caffold:request-workspace-route", "caffold:request-workspace-tab"]) {
      window.addEventListener(name, () => window.__workspaceRouteRequests.push(name), { capture: true });
    }
  });

  const notesTab = page.locator(
    'caffold-task-workspace-navigation button[data-workspace-mode="notes"]',
  );

  if (testInfo.project.name === "phone") {
    await notesTab.click();
    await expect(page).toHaveURL(/\/notes$/);
    await expect(notesNavigator(page)).toBeVisible();
  } else {
    // A single-pane width and a master-detail width, both wide enough for the pair.
    for (const width of [736, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(documentPane(page, "secondary")).toBeVisible();
      await notesTab.click();
      expect(await page.evaluate(() => window.__workspaceRouteRequests)).toEqual([]);
      await expect(page).toHaveURL(/\/notes\/storage\?beside=inbox$/);
      await expect(documentPane(page, "secondary").locator("caffold-markdown-preview h1")).toHaveText("Inbox");
    }
  }
});

test("a phone Note keeps the workspace tabs in Action Hint mode", { tag: "@phone" }, async ({
  page,
}) => {
  await stubNotes(page);
  await page.goto("/notes/inbox");
  await expect(notesTitle(page)).toHaveText("Inbox");

  const dialog = await enterActionHints(page);
  await expect(dialog.getByLabel(/ — Open Notes$/)).toBeVisible();
  await dialog.getByLabel(/Open Settings$/).click();
  await expect(page).toHaveURL("/settings");
});

test("a Note URL survives reload and browser history", { tag: "@server-changes" }, async ({
  page,
}) => {
  await stubNotes(page);
  await page.goto("/notes");
  const title = notesTitle(page);

  await treeEntry(page, "Inbox").click();
  await expect(page).toHaveURL(/\/notes\/inbox$/);
  await expect(title).toHaveText("Inbox");

  // Another Note is another screen, so it adds an entry.
  await treeEntry(page, "Projects").click();
  await treeEntry(page, "Decisions").click();
  await treeEntry(page, "Storage decision").click();
  await expect(page).toHaveURL(/\/notes\/storage$/);
  await expect(title).toHaveText("Storage decision");

  await page.reload();
  await expect(page).toHaveURL(/\/notes\/storage$/);
  await expect(title).toHaveText("Storage decision");

  await page.goBack();
  await expect(page).toHaveURL(/\/notes\/inbox$/);
  await expect(title).toHaveText("Inbox");
  await page.goForward();
  await expect(page).toHaveURL(/\/notes\/storage$/);
  await expect(title).toHaveText("Storage decision");
});

test("the directories that hold a Note stand above its Markdown and scroll with it under the header", { tag: "@server-steady" }, async ({
  page,
}) => {
  await stubNotes(page, {
    notes: {
      ...NOTES,
      storage: note("storage", {
        content: `# Storage\n\n${"Keep one current copy of every Note. ".repeat(400)}\n`,
      }),
    },
  });
  const box = (locator) => locator.evaluate((element) => element.getBoundingClientRect().toJSON());
  await page.goto("/notes/storage");
  const workspace = primaryDocument(page);
  const preview = workspace.locator("caffold-markdown-preview");
  const location = preview.locator(".notes-workspace-location");
  const heading = preview.locator("h1");
  await expect(location).toHaveText("Projects / Decisions");
  await expect(heading).toHaveText("Storage");

  // Nothing stands between the header and what scrolls under it.
  expect((await box(preview)).top).toBeCloseTo((await box(workspace.locator(".notes-workspace-detail-header"))).bottom, 1);
  const line = await box(location);
  const headingBox = await box(heading);
  expect(line.left).toBeCloseTo(headingBox.left, 1);
  expect(line.right).toBeCloseTo(headingBox.right, 1);
  expect(line.bottom).toBeLessThanOrEqual(headingBox.top);

  expect(await preview.evaluate((element) => {
    element.scrollTop = 120;
    return element.scrollTop;
  })).toBe(120);
  expect((await box(location)).top).toBeCloseTo(line.top - 120, 1);
});

test("a Note's images stay their descriptions", { tag: "@server-steady" }, async ({
  page,
}) => {
  const imageRequests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/image") {
      imageRequests.push(request.url());
    }
  });
  await stubNotes(page, {
    notes: {
      ...NOTES,
      inbox: note("inbox", {
        content: '# Inbox\n\n![Diagram](diagram.png)\n\n<img src="/shot.png" alt="Shot">\n',
      }),
    },
  });

  await page.goto("/notes/inbox");
  const preview = primaryDocument(page).locator("caffold-markdown-preview");
  await expect(preview.locator(".markdown-preview-image-placeholder")).toHaveText([
    "[Image: Diagram]",
    "[Image: Shot]",
  ]);
  await expect(preview.locator("img")).toHaveCount(0);
  expect(imageRequests).toEqual([]);
});

test("a missing Note and an empty Note each say what they are", { tag: "@server-steady" }, async ({
  page,
}) => {
  await stubNotes(page);
  await page.goto("/notes/gone");
  const workspace = primaryDocument(page);
  await expect(notesTitle(page)).toHaveText("Note not found");
  await expect(workspace.locator(".notes-workspace-message")).toHaveText("This note no longer exists.");
  await expect(workspace.locator("caffold-markdown-preview")).toBeHidden();

  await treeEntry(page, "Projects").click();
  await treeEntry(page, "Decisions").click();
  await treeEntry(page, "Blank").click();
  await expect(notesTitle(page)).toHaveText("Blank");
  await expect(workspace.locator(".notes-workspace-message")).toHaveText("This note is empty.");
  await expect(workspace.locator("caffold-markdown-preview")).toBeHidden();
});

test("an answer for a Note that was left never replaces the Note picked after it", { tag: "@server-changes" }, async ({
  page,
}) => {
  let release;
  let answered;
  const holdNote = {
    noteId: "storage",
    released: new Promise((resolve) => {
      release = resolve;
    }),
    answered: () => answered(),
  };
  const lateAnswer = new Promise((resolve) => {
    answered = resolve;
  });

  await stubNotes(page, { holdNote });
  const heldRequest = page.waitForRequest(/\/api\/notes\/storage(?:\?|$)/);
  await page.goto("/notes/storage");
  const held = await heldRequest;
  const abandoned = page.waitForEvent("requestfailed", (request) => request === held);

  await treeEntry(page, "Inbox").click();
  const title = notesTitle(page);
  await expect(title).toHaveText("Inbox");
  await abandoned;

  release();
  await lateAnswer;
  await expect(page).toHaveURL(/\/notes\/inbox$/);
  await expect(title).toHaveText("Inbox");
  await expect(primaryDocument(page).locator("caffold-markdown-preview h1")).toHaveText("Inbox");
});

test("Notes reads again and opens Notes after the app is attached again", { tag: "@server-changes" }, async ({
  page,
}) => {
  await stubNotes(page);
  await page.goto("/notes/storage");
  const title = notesTitle(page);
  await expect(title).toHaveText("Storage decision");

  await page.evaluate(() => {
    const shell = document.querySelector("caffold-app-shell");
    window.__notesDetachedShell = shell;
    shell.remove();
  });
  const treeRead = page.waitForRequest(/\/api\/notes(?:\?|$)/);
  await page.evaluate(() => {
    document.body.append(window.__notesDetachedShell);
  });
  await treeRead;

  await treeEntry(page, "Inbox").click();
  await expect(page).toHaveURL(/\/notes\/inbox$/);
  await expect(title).toHaveText("Inbox");
  await expect(primaryDocument(page).locator("caffold-markdown-preview h1")).toHaveText("Inbox");
});

test("coming back to Notes reads the top and every opened directory again", { tag: "@server-changes" }, async ({
  page,
}) => {
  let tree = TREE;
  const requests = await stubNotes(page, { tree: () => tree });
  await page.goto("/notes");
  await treeEntry(page, "Projects").click();
  await expect(treeEntry(page, "Decisions")).toBeVisible();

  const tabs = page.locator("caffold-task-workspace-navigation");
  await tabs.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);

  tree = {
    directories: TREE.directories,
    notes: [
      ...TREE.notes,
      { id: "added", directoryId: null, name: "Added by an agent", updatedAtMs: 5_000 },
      { id: "plan", directoryId: "projects", name: "Plan added by an agent", updatedAtMs: 5_000 },
    ],
  };
  const readsBefore = requests.levels.length;

  await tabs.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(treeEntry(page, "Added by an agent")).toBeVisible();
  await expect(treeEntry(page, "Plan added by an agent")).toBeVisible();
  expect(requests.levels.slice(readsBefore).sort()).toEqual(["", "projects"]);
});

function documentPane(page, side) {
  return page.locator(`caffold-note-document[data-note-side="${side}"]`);
}

test("side-by-side selection replaces either pane, cancels, and closes to the committed primary", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await stubNotes(page);
  await page.goto("/notes/storage");
  const primary = documentPane(page, "primary");
  const secondary = documentPane(page, "secondary");
  const listTitle = notesNavigator(page).locator(".notes-navigator-title");
  await expect(listTitle).toHaveText("Notes");

  await primary.getByRole("button", { name: "View side by side" }).click();
  await expect(primary).toBeVisible();
  await expect(treeEntry(page, "Storage decision")).toBeDisabled();
  await expect(page).toHaveURL(/\/notes\/storage$/);
  // Choosing a note puts the selection's title where the list's name was.
  await expect(listTitle).toBeHidden();
  await expect(
    notesNavigator(page).getByRole("heading", { name: "Choose a note to read alongside" }),
  ).toBeVisible();
  await notesNavigator(page).getByRole("button", { name: "Cancel note selection" }).click();
  await expect(primary.getByRole("button", { name: "View side by side" })).toBeFocused();

  await primary.getByRole("button", { name: "View side by side" }).click();
  await treeEntry(page, "Inbox").click();
  await expect(page).toHaveURL(/\/notes\/storage\?beside=inbox$/);
  await expect(secondary.locator("caffold-markdown-preview h1")).toHaveText("Inbox");

  // A pair names each Note on its picker, inside a title row that clips.
  const picker = primary.getByRole("button", { name: /choose another note/ });
  await page.mouse.move(0, 0);
  await picker.evaluate((element) => element.blur());
  const resting = await focusLook(picker, "span");
  await picker.hover();
  const hovered = await focusLook(picker, "span");
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift");
  await picker.evaluate((element) => element.focus());
  expect(await picker.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  const focused = await focusLook(picker, "span");
  expect(focused).not.toEqual(resting);
  expect(hovered).toEqual(await pointerHovers(page) ? focused : resting);

  await primary.getByRole("button", { name: /choose another note/ }).click();
  await expect(treeEntry(page, "Inbox")).toBeDisabled();
  await expect(notesNavigator(page).getByRole("heading", { name: "Choose another note" })).toBeVisible();
  await expect(secondary.locator("caffold-markdown-preview h1")).toBeVisible();
  await secondary.getByRole("button", { name: "Close side by side" }).click();
  await expect(page).toHaveURL(/\/notes\/storage$/);
  await expect(primary.locator("caffold-markdown-preview h1")).toHaveText("Storage");
  await expect(listTitle).toBeVisible();

  await primary.getByRole("button", { name: "View side by side" }).click();
  await treeEntry(page, "Inbox").click();
  await primary.getByRole("button", { name: /choose another note/ }).click();
  await treeEntry(page, "Blank").click();
  await expect(page).toHaveURL(/\/notes\/blank\?beside=inbox$/);
  await expect(primary.locator(".notes-workspace-message")).toHaveText("This note is empty.");

  await secondary.getByRole("button", { name: /choose another note/ }).click();
  await notesNavigator(page).getByRole("button", { name: "Cancel note selection" }).press("Escape");
  await expect(secondary.getByRole("button", { name: /choose another note/ })).toBeFocused();
  await secondary.getByRole("button", { name: /choose another note/ }).click();
  await notesNavigator(page).getByRole("button", { name: "Close side by side" }).click();
  await expect(page).toHaveURL(/\/notes\/blank$/);
  await captureReviewScreenshot(page, testInfo, "notes-side-by-side-closed");
});

test("side-by-side and note selection buttons draw their icons in the Note details button's color", { tag: "@server-steady" }, async ({ page }) => {
  await stubNotes(page);
  await page.goto("/notes/storage");
  const primary = documentPane(page, "primary");
  const secondary = documentPane(page, "secondary");
  const details = primary.getByRole("button", { name: "Note details" });
  await expect(details).toBeVisible();
  const color = await details.evaluate((element) => getComputedStyle(element).color);

  await expect(primary.getByRole("button", { name: "View side by side" })).toHaveCSS("color", color);
  await primary.getByRole("button", { name: "View side by side" }).click();
  await expect(notesNavigator(page).getByRole("button", { name: "Cancel note selection" })).toHaveCSS("color", color);
  await treeEntry(page, "Inbox").click();
  await expect(secondary.getByRole("button", { name: "Close side by side" })).toHaveCSS("color", color);
  await secondary.getByRole("button", { name: /choose another note/ }).click();
  await expect(notesNavigator(page).getByRole("button", { name: "Close side by side" })).toHaveCSS("color", color);
});

test("leaving the Note while choosing its companion leaves focus on the empty pane without a ring", { tag: ["@desktop", "@foldable"] }, async ({ page }) => {
  await stubNotes(page);
  await page.goto("/notes");
  await treeEntry(page, "Inbox").click();
  await expect(page).toHaveURL(/\/notes\/inbox$/);
  const primary = documentPane(page, "primary");
  await primary.getByRole("button", { name: "View side by side" }).press("Enter");
  await expect(treeEntry(page, "Inbox")).toBeDisabled();
  await expect(treeEntry(page, "Projects")).toBeFocused();

  await page.goBack();
  await expect(page).toHaveURL(/\/notes$/);
  const pane = primary.locator(".notes-workspace-detail-pane");
  await expect(pane).toBeFocused();
  expect(await pane.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  await expect(pane).toHaveCSS("outline-style", "none");
});

test("a pair uses two equal columns across foldable widths and retains the route on a narrow screen", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await stubNotes(page);
  await page.goto("/notes/history?beside=inbox");
  const primary = documentPane(page, "primary");
  const secondary = documentPane(page, "secondary");

  for (const width of [641, 736, 899, 900, 933, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(primary).toBeVisible();
    await expect(secondary).toBeVisible();
    const a = await primary.boundingBox();
    const b = await secondary.boundingBox();
    expect(a.x).toBe(0);
    expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(1);
    expect(b.x).toBeCloseTo(a.width + 1, 0);
    await expect(notesNavigator(page)).toBeHidden();
    await expect(page.locator("caffold-task-workspace-navigation")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await captureReviewScreenshot(page, testInfo, "notes-side-by-side");

  await primary.getByRole("button", { name: /choose another note/ }).click();
  await page.setViewportSize({ width: 640, height: 800 });
  await expect(primary).toBeVisible();
  await expect(secondary).toBeHidden();
  await expect(notesNavigator(page)).toBeHidden();
  await expect(page).toHaveURL(/\/notes\/history\?beside=inbox$/);

  await page.setViewportSize({ width: 736, height: 800 });
  await expect(notesNavigator(page)).toBeVisible();
  await expect(primary).toBeHidden();
  await secondary.getByRole("button", { name: "Close side by side" }).click();
  await expect(page).toHaveURL(/\/notes\/history$/);
});

test("the primary preview retains its reading position through placement, picker cancellation and tab return", { tag: ["@desktop", "@foldable"] }, async ({ page }) => {
  const longNotes = { ...NOTES, inbox: note("inbox", { content: "# Inbox\n\n" + "Text\n\n".repeat(200) }), storage: note("storage", { content: "# Storage\n\n" + "Text\n\n".repeat(200) }) };
  await stubNotes(page, { notes: longNotes });
  await page.goto("/notes/storage");
  const primary = documentPane(page, "primary");
  const secondary = documentPane(page, "secondary");
  const preview = primary.locator("caffold-markdown-preview");
  await expect(preview.locator("h1")).toHaveText("Storage");

  await preview.evaluate((element) => { element.scrollTop = 250; element.dataset.retained = "yes"; });
  await primary.getByRole("button", { name: "View side by side" }).click();
  await expect.poll(() => preview.evaluate((element) => element.scrollTop)).toBe(250);

  await treeEntry(page, "Inbox").click();
  await expect(secondary.locator("caffold-markdown-preview h1")).toHaveText("Inbox");
  await secondary.locator("caffold-markdown-preview").evaluate((element) => { element.scrollTop = 180; });
  await primary.getByRole("button", { name: /choose another note/ }).click();
  await notesNavigator(page).getByRole("button", { name: "Cancel note selection" }).click();
  await expect.poll(() => preview.evaluate((element) => element.scrollTop)).toBe(250);

  const tabs = page.locator("caffold-task-workspace-navigation");
  await tabs.getByRole("button", { name: "Notes", exact: true }).click();
  await tabs.locator('button[data-workspace-mode="settings"]').click();
  await tabs.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(page).toHaveURL(/\/notes\/storage\?beside=inbox$/);
  await expect.poll(() => preview.evaluate((element) => element.scrollTop)).toBe(250);
  await expect.poll(() => secondary.locator("caffold-markdown-preview").evaluate((element) => element.scrollTop)).toBe(180);
  await expect(preview).toHaveAttribute("data-retained", "yes");

  await page.reload();
  await expect(primary.locator("caffold-markdown-preview h1")).toHaveText("Storage");
  await expect(secondary.locator("caffold-markdown-preview h1")).toHaveText("Inbox");
});

test("a missing secondary leaves the primary readable and each pane owns its Info and Scroll targets", { tag: ["@desktop", "@foldable"] }, async ({ page }) => {
  await stubNotes(page);
  await page.goto("/notes/storage?beside=missing");
  const primary = documentPane(page, "primary");
  const secondary = documentPane(page, "secondary");
  await expect(primary.locator("caffold-markdown-preview h1")).toHaveText("Storage");
  await expect(secondary.locator(".notes-workspace-message")).toHaveText("This note no longer exists.");

  await secondary.getByRole("button", { name: /choose another note/ }).click();
  await treeEntry(page, "Inbox").click();
  for (const pane of [primary, secondary]) {
    await pane.getByRole("button", { name: "Note details" }).click();
    await expect(pane.locator(".notes-info-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(pane.locator(".notes-info-popover")).toBeHidden();
  }

  const scope = await page.locator("caffold-notes-workspace").evaluate((element) => ({
    targets: element.actionHintScope().targets.map((target) => target.id),
    surfaces: element.scrollSurfaceScope().surfaces.map((surface) => surface.id),
  }));
  expect(new Set(scope.targets).size).toBe(scope.targets.length);
  expect(scope.surfaces).toHaveLength(2);
});

test("each pane offers the header actions it shows as Action Hints", { tag: "@desktop" }, async ({ page }) => {
  await stubNotes(page);
  await page.goto("/notes/storage?beside=inbox");
  await expect(documentPane(page, "primary").locator("caffold-markdown-preview h1")).toHaveText("Storage");
  await expect(documentPane(page, "secondary").locator("caffold-markdown-preview h1")).toHaveText("Inbox");

  const headerTargets = async () =>
    (await workspaceTargets(page, "notes:"))
      .filter(([id]) => !id.includes(":tree:") && !id.includes(":content:"));
  await expect.poll(headerTargets).toEqual([
    ["primary:choose", "Storage decision, choose another note"],
    ["primary:storage:details:open", "Note details"],
    ["secondary:choose", "Inbox, choose another note"],
    ["secondary:close", "Close side by side"],
    ["secondary:inbox:details:open", "Note details"],
  ]);

  await documentPane(page, "secondary").getByRole("button", { name: /choose another note/ }).click();
  await expect.poll(async () =>
    (await headerTargets()).filter(([id]) => id.startsWith("navigator:")),
  ).toEqual([
    ["navigator:cancel", "Cancel note selection"],
    ["navigator:close", "Close side by side"],
  ]);
});

test("a paired URL on phone retains the pair while showing only the primary and semantic Back", { tag: "@phone" }, async ({ page }) => {
  await stubNotes(page);
  await page.goto("/notes/storage?beside=inbox");
  await expect(documentPane(page, "primary").locator("caffold-markdown-preview h1")).toHaveText("Storage");
  await expect(documentPane(page, "secondary")).toBeHidden();
  await expect(notesNavigator(page)).toBeHidden();
  await expect(page.locator("caffold-task-workspace-navigation")).toBeVisible();
  await documentPane(page, "primary").getByRole("button", { name: "Back to notes" }).click();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(notesNavigator(page)).toBeVisible();
});

test("a Note keeps Caffold links in place and leaves unknown relative paths as text", { tag: "@server-steady" }, async ({ page }) => {
  const task = await installTaskLoopFixture(page);
  await task.seedCompletedTask();
  const path = `/tasks/${task.taskId}`;
  await stubNotes(page, {
    notes: {
      ...NOTES,
      inbox: note("inbox", {
        content: [
          `[Task](${path}) and [Review](${path}/review?nav=files)`,
          "[Coordinator](/bots/pm) and [Preferences](/settings/appearance)",
          "[File](local.md) [API](/api/health) [Unknown](/tasks/t/unknown)",
          "[Host](//example.com/docs) [Web](https://example.com/docs)",
          "[Email](mailto:team@example.com)",
        ].join("\n\n"),
      }),
    },
  });

  await page.goto("/notes/inbox");
  const preview = primaryDocument(page).locator("caffold-markdown-preview");
  for (const [name, address] of [
    ["Task", path], ["Review", path + "/review?nav=files"],
    ["Coordinator", "/bots/pm"], ["Preferences", "/settings/appearance"],
  ]) {
    const link = preview.getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("href", address);
    await expect(link).not.toHaveAttribute("target", /.+/);
  }
  await expect(preview.getByRole("link")).toHaveCount(6);
  await expect(preview.getByRole("link", { name: "Email" })).toHaveAttribute("target", "_blank");
  await expect(preview).toContainText("File API Unknown");
  const web = preview.getByRole("link", { name: "Web" });
  await expect(web).toHaveAttribute("target", "_blank");
  await expect(web).toHaveAttribute("rel", "noreferrer");

  const origin = await page.evaluate(() => performance.timeOrigin);
  await preview.getByRole("link", { name: "Task", exact: true }).click();
  await expect(page).toHaveURL(path);
  await expect(page.locator("caffold-tasks-page")).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goForward();
  await expect(page).toHaveURL(path);
});

test("a Note's link to another Note opens it in place and Back returns to the linking Note", { tag: "@server-steady" }, async ({ page }) => {
  await stubNotes(page, {
    notes: {
      ...NOTES,
      storage: note("storage", {
        content: [
          "# Storage",
          "",
          "See [the inbox](/notes/inbox), [the inbox beside a blank](/notes/inbox?beside=blank),",
          "[the decision log](decisions.md) and [the docs](https://example.com/docs).",
          "",
        ].join("\n"),
      }),
    },
  });

  await page.goto("/notes/storage");
  const preview = documentPane(page, "primary").locator("caffold-markdown-preview");
  const inbox = preview.getByRole("link", { name: "the inbox", exact: true });
  await expect(inbox).toHaveAttribute("href", "/notes/inbox");
  await expect(inbox).not.toHaveAttribute("target", /.+/);
  await expect(preview.getByRole("link", { name: "the inbox beside a blank" }))
    .toHaveAttribute("href", "/notes/inbox?beside=blank");
  await expect(preview.getByRole("link", { name: "the decision log" })).toHaveCount(0);
  await expect(preview).toContainText("the decision log");
  await expect(preview.getByRole("link", { name: "the docs" })).toHaveAttribute("target", "_blank");

  await inbox.click();
  await expect(page).toHaveURL(/\/notes\/inbox$/);
  await expect(preview.locator("h1")).toHaveText("Inbox");
  await page.goBack();
  await expect(page).toHaveURL(/\/notes\/storage$/);
  await expect(preview.locator("h1")).toHaveText("Storage");

  await activateActionHint(page, /Open the inbox beside a blank$/);
  await expect(page).toHaveURL(/\/notes\/inbox\?beside=blank$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/notes\/storage$/);
});

test("brings a linked Note into view once its folder and navigator are shown", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await stubNotes(page, {
    tree: {
      ...TREE,
      notes: [
        ...TREE.notes,
        ...Array.from({ length: 72 }, (_, index) => ({
          id: `folder-note-${index}`,
          directoryId: "decisions",
          name: `Note ${String(index).padStart(2, "0")}`,
          updatedAtMs: 1_000,
        })),
      ],
    },
    notes: {
      ...NOTES,
      inbox: note("inbox", { content: "[Read the storage decision](/notes/storage)" }),
    },
  });

  const folderRequested = Promise.withResolvers();
  const folderReply = Promise.withResolvers();
  const decisions = (url) => url.pathname === "/api/notes" &&
    url.searchParams.get("directoryId") === "decisions";
  await page.route(decisions, async (route) => {
    folderRequested.resolve();
    await folderReply.promise;
    await route.fallback();
  });
  try {
    await page.goto("/notes/inbox");
    await primaryDocument(page).getByRole("link", { name: "Read the storage decision" }).click();
    await folderRequested.promise;
    await expect(notesTitle(page)).toHaveText("Storage decision");
    const target = treeEntry(page, "Storage decision");
    await expect(target).toHaveCount(0);

    folderReply.resolve();
    await expect(target).toHaveAttribute("aria-current", "true");
    if (testInfo.project.name === "phone") {
      await expect(notesNavigator(page)).toBeHidden();
      await captureReviewScreenshot(page, testInfo, "note-link-phone");
      await page.setViewportSize({ width: 1280, height: 844 });
    }
    await expect(target).toBeInViewport();
    await expect.poll(() => target.evaluate((row) => {
      const scrollport = row.closest(".file-tree-scroll");
      const clearance = Number.parseFloat(getComputedStyle(scrollport).scrollPaddingBottom) || 0;
      const rowBox = row.getBoundingClientRect();
      const scrollBox = scrollport.getBoundingClientRect();
      return rowBox.top >= scrollBox.top - 1 &&
        rowBox.bottom <= scrollBox.bottom - clearance + 1;
    })).toBe(true);
    await captureReviewScreenshot(page, testInfo, "note-link-visible-row");

    const scrollport = notesNavigator(page).locator(".file-tree-scroll");
    await scrollport.evaluate((element) => { element.scrollTop = 96; });
    await expect(target).not.toBeInViewport();
    const tabs = page.locator("caffold-task-workspace-navigation");
    await tabs.locator('button[data-workspace-mode="settings"]').click();
    const refreshed = page.waitForResponse((response) => decisions(new URL(response.url())));
    await tabs.getByRole("button", { name: "Notes", exact: true }).click();
    await refreshed;
    await expect(target).toHaveAttribute("aria-current", "true");
    await expect.poll(() => scrollport.evaluate((element) => element.scrollTop)).toBe(96);
    await expect(target).not.toBeInViewport();
  } finally {
    folderReply.resolve();
  }
});

test("a Note link inside a pair opens that Note alone and Back restores the pair", { tag: ["@desktop", "@foldable"] }, async ({ page }) => {
  await stubNotes(page, {
    notes: { ...NOTES, inbox: note("inbox", { content: "# Inbox\n\nRead [the storage decision](/notes/storage).\n" }) },
  });
  await page.goto("/notes/history?beside=inbox");
  const primary = documentPane(page, "primary");
  const secondary = documentPane(page, "secondary");
  await expect(secondary.locator("caffold-markdown-preview h1")).toHaveText("Inbox");

  await secondary.getByRole("link", { name: "the storage decision" }).click();
  await expect(page).toHaveURL(/\/notes\/storage$/);
  await expect(primary.locator("caffold-markdown-preview h1")).toHaveText("Storage");
  await expect(secondary).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/\/notes\/history\?beside=inbox$/);
  await expect(primary.locator("caffold-markdown-preview h1")).toHaveText(LONG_NOTE_NAME);
  await expect(secondary.locator("caffold-markdown-preview h1")).toHaveText("Inbox");
});

test("a failed companion retries independently and foreground recovery refreshes both committed documents", { tag: "@desktop" }, async ({ page }) => {
  const notes = { ...NOTES };
  let failCompanion = true;
  const counts = { storage: 0, inbox: 0 };
  await stubNotes(page, { notes });
  await page.route(/\/api\/notes\/(storage|inbox)$/, (route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop();
    counts[id] += 1;
    return route.fulfill(id === "inbox" && failCompanion
      ? { status: 500, json: { error: { code: "internal", message: "Companion unavailable" } } }
      : { json: notes[id] });
  });

  await page.goto("/notes/storage?beside=inbox");
  const primary = documentPane(page, "primary");
  const secondary = documentPane(page, "secondary");
  await expect(primary.locator("caffold-markdown-preview h1")).toHaveText("Storage");
  await expect(secondary.locator(".notes-workspace-message")).toHaveText("Companion unavailable");
  await expect.poll(() => workspaceTargets(page, "notes:secondary:"))
    .toContainEqual(["retry", "Retry"]);

  const primaryReads = counts.storage;
  failCompanion = false;
  await secondary.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(secondary.locator("caffold-markdown-preview h1")).toHaveText("Inbox");
  expect(counts.storage).toBe(primaryReads);

  notes.storage = note("storage", { content: "# Refreshed primary" });
  notes.inbox = note("inbox", { content: "# Refreshed companion" });
  await page.locator("caffold-notes-workspace").evaluate((notes) => notes.reload());
  await expect(primary.locator("caffold-markdown-preview h1")).toHaveText("Refreshed primary");
  await expect(secondary.locator("caffold-markdown-preview h1")).toHaveText("Refreshed companion");
});

test("a pair preserves the shared collapsed preference and keeps the Note's history entry", { tag: "@desktop" }, async ({ page }) => {
  await stubNotes(page);
  await page.goto("/notes/storage");
  await page.getByRole("button", { name: "Hide navigation pane" }).click();
  await documentPane(page, "primary").getByRole("button", { name: "View side by side" }).click();
  await expect(page.locator("caffold-task-workspace-navigation")).toBeVisible();
  await treeEntry(page, "Inbox").click();
  await expect(page).toHaveURL(/\/notes\/storage\?beside=inbox$/);
  await documentPane(page, "secondary").getByRole("button", { name: "Close side by side" }).click();
  await expect(page.getByRole("button", { name: "Show navigation pane" })).toBeVisible();
  await expect(notesNavigator(page)).toBeHidden();

  await page.goBack();
  await expect(page).toHaveURL(/\/notes$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/notes\/storage$/);
});

test("constrained pairs keep long headings and horizontal code inside their panes at appearance extremes", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await stubNotes(page, { notes: { ...NOTES, history: note("history", {
    content: "# Long code\n\n```text\n" + "long_value_".repeat(100) + "\n```\n",
  }) } });
  await page.setViewportSize({ width: 736, height: 704 });
  await page.goto("/notes/history?beside=inbox");
  const primary = documentPane(page, "primary");
  const secondary = documentPane(page, "secondary");
  const settingsModule = await importPageModule(page, "/assets/settings.js");

  for (const [scale, theme] of [[90, "light"], [120, "dark"]]) {
    await settingsModule.evaluate((settings, { scale, theme }) => {
      settings.setAppearanceRangeSetting("interfaceScalePercent", scale);
      settings.setThemeMode(theme);
    }, { scale, theme });
    for (const pane of [primary, secondary]) {
      const metrics = await pane.evaluate((element) => {
        const header = element.shadowRoot.querySelector("header").getBoundingClientRect();
        const title = element.shadowRoot.querySelector("h1").getBoundingClientRect();
        const actions = element.shadowRoot.querySelector(".note-document-actions").getBoundingClientRect();
        return { header: header.height, titleEnd: title.right, actionsStart: actions.left,
          width: element.clientWidth, scrollWidth: element.scrollWidth };
      });
      expect(metrics.titleEnd).toBeLessThanOrEqual(metrics.actionsStart);
      expect(metrics.scrollWidth).toBe(metrics.width);
    }
    await expect(primary.locator("pre")).toBeVisible();
    expect(await primary.locator("pre").evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(736);
    await captureReviewScreenshot(page, testInfo, `notes-constrained-${theme}`);
  }
});

test("paired Notes in a wide window size four equal floating tabs from the selected font and keep that width", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await stubNotes(page);
  await routeHostFaces(page, ["inter", "pretendard"]);
  await page.goto("/notes/storage?beside=inbox");
  await expect(documentPane(page, "primary").locator("caffold-markdown-preview h1")).toHaveText("Storage");
  await expect(documentPane(page, "secondary").locator("caffold-markdown-preview h1")).toHaveText("Inbox");
  const footer = page.locator("caffold-task-workspace-navigation");
  const fontWidths = [];
  const settingsModule = await importPageModule(page, "/assets/settings.js");

  for (const preset of ["geist-sans", "inter", "pretendard", "system"]) {
    for (const [scale, theme] of [[100, "light"], [90, "light"], [120, "dark"]]) {
      await page.setViewportSize({ width: 1920, height: 704 });
      await settingsModule.evaluate((settings, { scale, theme, preset }) => {
        settings.setUiTypefacePreset(preset);
        settings.setAppearanceRangeSetting("interfaceScalePercent", scale);
        settings.setThemeMode(theme);
      }, { scale, theme, preset });
      await footer.evaluate(async (element) => {
        element.getBoundingClientRect();
        await document.fonts.ready;
      });
      // Inter and Pretendard come from the host and draw once their faces load.
      if (!["geist-sans", "system"].includes(preset)) {
        await expect.poll(() =>
          page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--font-ui")),
        ).toContain(`Caffold font ${preset}`);
      }

      const naturalWidth = (await footer.boundingBox()).width;
      fontWidths.push({ preset, scale, naturalWidth });
      for (const width of [900, 933, 1280, 1920]) {
        await page.setViewportSize({ width, height: 704 });
        await expect(footer).toBeVisible();
        const geometry = await footer.evaluate((element, secondaryDocument) => {
          const group = element.shadowRoot.querySelector(".task-workspace-navigation");
          const buttons = [...group.querySelectorAll("button")];
          const box = element.getBoundingClientRect();
          const pane = element.parentElement.querySelector(":scope > .task-workspace-master-pane");
          const paneBox = pane.getBoundingClientRect();
          const primary = pane.querySelector("caffold-note-document").getBoundingClientRect();
          const secondary = secondaryDocument.getBoundingClientRect();
          const rootFontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
          const hostStyle = getComputedStyle(element);
          const frameWidth = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"]
            .reduce((total, property) => total + Number.parseFloat(hostStyle[property]), 0);
          const largestContentWidth = Math.max(...buttons.map((button) => {
            const style = getComputedStyle(button);
            return Math.max(
              Math.max(...[...button.children].map((child) => child.getBoundingClientRect().width))
                + Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight),
              Number.parseFloat(style.minInlineSize),
            );
          }));
          return {
            inset: rootFontSize * 0.625,
            width: box.width, paneWidth: paneBox.width,
            neededWidth: largestContentWidth * 4 + Number.parseFloat(getComputedStyle(group).columnGap) * 3 + frameWidth,
            buttonWidths: buttons.map((button) => button.getBoundingClientRect().width),
            leftInset: box.left - paneBox.left, bottomInset: paneBox.bottom - box.bottom,
            primaryBottom: primary.bottom, secondaryBottom: secondary.bottom, paneBottom: paneBox.bottom,
            labelsFit: buttons.every((button) => {
              const buttonBox = button.getBoundingClientRect();
              return [...button.children].every((child) => {
                const childBox = child.getBoundingClientRect();
                return childBox.left >= buttonBox.left && childBox.right <= buttonBox.right;
              });
            }),
            pageWidth: document.documentElement.scrollWidth,
          };
        }, await documentPane(page, "secondary").elementHandle());
        expect(geometry.paneWidth).toBeCloseTo((width - 1) / 2, 1);
        expect(geometry.width).toBeCloseTo(naturalWidth, 1);
        if (width === 1920) expect(geometry.width).toBeCloseTo(geometry.neededWidth, 0);
        expect(Math.max(...geometry.buttonWidths) - Math.min(...geometry.buttonWidths)).toBeLessThan(0.02);
        expect(geometry.leftInset).toBeCloseTo(geometry.inset, 1);
        expect(geometry.bottomInset).toBeCloseTo(geometry.inset, 1);
        expect(geometry.primaryBottom).toBeCloseTo(geometry.paneBottom, 1);
        expect(geometry.secondaryBottom).toBeCloseTo(geometry.primaryBottom, 1);
        expect(geometry.labelsFit).toBe(true);
        expect(geometry.pageWidth).toBe(width);
        if ((preset === "geist-sans" && scale === 100 && [933, 1920].includes(width)) ||
            (preset === "pretendard" && scale === 120 && width === 900)) {
          await captureReviewScreenshot(page, testInfo, `notes-intrinsic-${preset}-${scale}-${width}`);
        }
      }
    }
  }

  await testInfo.attach("floating-font-widths", {
    body: JSON.stringify(fontWidths, null, 2),
    contentType: "application/json",
  });
});

test("a second Note opens beside the first without moving the workspace tabs", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await stubNotes(page);
  const tabs = page.locator("caffold-task-workspace-navigation");

  for (const width of [641, 736, 899, 900, 1280]) {
    await page.setViewportSize({ width, height: 704 });
    await page.goto("/notes/storage");
    await expect(documentPane(page, "primary").locator("caffold-markdown-preview h1")).toHaveText("Storage");
    await page.evaluate(() => document.fonts.ready);
    const alone = await tabs.boundingBox();

    await documentPane(page, "primary").getByRole("button", { name: "View side by side" }).click();
    await expect(notesNavigator(page).getByRole("heading", { name: "Choose a note to read alongside" })).toBeVisible();
    expect(await tabs.boundingBox()).toEqual(alone);

    await treeEntry(page, "Inbox").click();
    await expect(documentPane(page, "secondary").locator("caffold-markdown-preview h1")).toHaveText("Inbox");
    expect(await tabs.boundingBox()).toEqual(alone);
    if (width === 736) await captureReviewScreenshot(page, testInfo, "notes-pair-tabs");
  }
});

test("a pair's Notes scroll their last paragraph above the floating panel where it stands over them", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await page.context().route("https://example.com/floating-note", (route) => route.fulfill({ body: "Opened the last link." }));
  const long = (name) => `# ${name}\n\n` + "Read here.\n\n".repeat(80) + "[Last paragraph](https://example.com/floating-note)";
  await stubNotes(page, { notes: {
    ...NOTES,
    storage: note("storage", { content: long("Storage") }),
    inbox: note("inbox", { content: long("Inbox") }),
  } });
  const last = (side) => documentPane(page, side).getByRole("link", { name: "Last paragraph" });

  // The panel crosses both Notes in a foldable held upright, and stands over
  // the first alone in a wider window.
  for (const [width, companionCovered] of [[736, true], [933, false]]) {
    await page.setViewportSize({ width, height: 440 });
    await page.goto("/notes/storage?beside=inbox");
    for (const side of ["primary", "secondary"]) {
      await expect(last(side)).toBeAttached();
      const preview = documentPane(page, side).locator("caffold-markdown-preview");
      expect((await preview.locator("h1").boundingBox()).y).toBeGreaterThan((await preview.boundingBox()).y);
      await preview.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    }

    const panel = await page.locator("caffold-task-workspace-navigation").boundingBox();
    const bottom = async (side) => {
      const box = await last(side).boundingBox();
      return box.y + box.height;
    };
    expect(await bottom("primary")).toBeLessThan(panel.y);
    expect(await bottom("secondary") < panel.y).toBe(companionCovered);
    await captureReviewScreenshot(page, testInfo, `notes-floating-scroll-end-${width}`);
  }

  const opened = page.waitForEvent("popup");
  await last("primary").click();
  const popup = await opened;
  await expect(popup).toHaveURL("https://example.com/floating-note");
  await popup.close();
});

test("the last Note remains selectable above the floating panel in the list and in either picker", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  const entries = Array.from({ length: 40 }, (_, index) => ({
    id: `floating-note-${index}`, directoryId: null, name: `Floating Note ${String(index).padStart(2, "0")}`, updatedAtMs: 1_000,
  }));
  await stubNotes(page, {
    tree: { directories: [], notes: entries },
    notes: { ...NOTES, ...Object.fromEntries(entries.map((entry) => [entry.id, note("inbox", { id: entry.id, name: entry.name })])) },
  });
  await page.setViewportSize({ width: 736, height: 440 });

  for (const side of ["list", "primary", "secondary"]) {
    await page.goto(side === "list" ? "/notes" : "/notes/storage?beside=inbox");
    if (side !== "list") await documentPane(page, side).locator(".note-document-title-picker").click();
    const navigator = page.locator(side === "secondary" ? "caffold-notes-workspace > caffold-notes-navigator" : ".task-workspace-master-pane > caffold-notes-navigator");
    const last = navigator.getByRole("button", { name: "Floating Note 39", exact: true });
    await expect(last).toBeAttached();
    await navigator.locator(".file-tree-scroll").evaluate((element) => { element.scrollTop = element.scrollHeight; });
    const lastBox = await last.boundingBox();
    const panel = await page.locator("caffold-task-workspace-navigation").boundingBox();
    expect(lastBox.y + lastBox.height).toBeLessThan(panel.y);
    await captureReviewScreenshot(page, testInfo, `notes-floating-${side}-end`);
    await last.click();
    await expect(page).toHaveURL(side === "list" ? "/notes/floating-note-39" : side === "primary" ? "/notes/floating-note-39?beside=inbox" : "/notes/storage?beside=floating-note-39");
  }
});

test("changing the primary through an empty Note resets only that preview and closing retains the committed reading position", { tag: ["@desktop", "@foldable"] }, async ({ page }) => {
  await stubNotes(page, { notes: {
    ...NOTES,
    storage: note("storage", { content: "# Storage\n\n" + "Read here.\n\n".repeat(150) }),
    inbox: note("inbox", { content: "# Inbox\n\n" + "Companion.\n\n".repeat(150) }),
  } });

  await page.goto("/notes/storage?beside=inbox");
  const primary = documentPane(page, "primary");
  const secondary = documentPane(page, "secondary");
  const a = primary.locator("caffold-markdown-preview");
  const b = secondary.locator("caffold-markdown-preview");
  await expect(a.locator("h1")).toHaveText("Storage");
  await expect(b.locator("h1")).toHaveText("Inbox");
  await a.evaluate((element) => { element.scrollTop = 220; });
  await b.evaluate((element) => { element.scrollTop = 180; });

  await primary.getByRole("button", { name: /choose another note/ }).click();
  await treeEntry(page, "Blank").click();
  await expect(primary.locator(".notes-workspace-message")).toHaveText("This note is empty.");
  await primary.getByRole("button", { name: /choose another note/ }).click();
  await treeEntry(page, "Storage decision").click();
  await expect(a).toBeVisible();
  await expect(a.locator("h1")).toHaveText("Storage");
  await expect.poll(() => a.evaluate((element) => element.scrollTop)).toBe(0);
  await expect.poll(() => b.evaluate((element) => element.scrollTop)).toBe(180);

  await a.evaluate((element) => { element.scrollTop = 220; });
  await secondary.getByRole("button", { name: "Close side by side" }).click();
  await expect(page).toHaveURL(/\/notes\/storage$/);
  await expect.poll(() => a.evaluate((element) => element.scrollTop)).toBe(220);
});


test("floating navigation excludes covered Notes tree and picker rows, and none of a companion picker it does not reach", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  const entries = Array.from({ length: 40 }, (_, index) => ({
    id: `occlusion-note-${index}`, directoryId: null, name: `Occlusion Note ${String(index).padStart(2, "0")}`, updatedAtMs: 1_000,
  }));
  await stubNotes(page, { tree: { directories: [], notes: entries }, notes: {
    ...NOTES, ...Object.fromEntries(entries.map((entry) => [entry.id, note("inbox", { id: entry.id, name: entry.name })])),
  } });

  // In a wider window the panel stands over the first pane alone.
  for (const [side, width] of [["list", 736], ["primary", 736], ["secondary", 736], ["secondary", 933]]) {
    await page.setViewportSize({ width, height: 440 });
    await page.goto(side === "list" ? "/notes" : "/notes/storage?beside=inbox");
    if (side !== "list") await documentPane(page, side).locator(".note-document-title-picker").click();
    const selector = side === "secondary" ? "caffold-notes-workspace > caffold-notes-navigator" : ".task-workspace-master-pane > caffold-notes-navigator";
    await expect(page.locator(selector).getByRole("button", { name: "Occlusion Note 39", exact: true })).toBeAttached();
    const initial = await workspaceOcclusionTargets(page.locator(selector));
    expect(initial.covered.length > 0).toBe(side !== "secondary" || width === 736);
    expect(initial.clear.length).toBeGreaterThan(0);

    const dialog = await enterActionHints(page);
    for (const label of initial.covered) await expect(dialog.getByLabel(new RegExp(` — ${label}$`))).toHaveCount(0);
    for (const label of initial.clear) await expect(dialog.getByLabel(new RegExp(` — ${label}$`))).toBeVisible();
    await expect(dialog.getByLabel(/Open Tasks$/)).toBeVisible();
    await captureReviewScreenshot(page, testInfo, `floating-notes-hints-${side}-${width}`);
    await page.keyboard.press("Escape");

    await page.locator(selector).locator(".file-tree-scroll").evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await enterActionHints(page);
    const last = dialog.getByLabel(/ — Open Occlusion Note 39$/);
    await expect(last).toBeVisible();
    await page.keyboard.type((await last.getAttribute("data-action-hint-code")).toLowerCase());
    await expect(page).toHaveURL(side === "list" ? "/notes/occlusion-note-39" : side === "primary" ? "/notes/occlusion-note-39?beside=inbox" : "/notes/storage?beside=occlusion-note-39");
  }
});

test("covered Markdown links are excluded and companion frozen hints survive primary scrolling", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  const content = (name) => `# ${name}\n\n` + Array.from({ length: 40 }, (_, index) => `[${name} ${String(index).padStart(2, "0")}](https://example.com/${name}/${index})`).join("\n\n");
  await stubNotes(page, { notes: {
    ...NOTES, storage: note("storage", { content: content("Primary") }), inbox: note("inbox", { content: content("Companion") }),
  } });
  await page.context().route("https://example.com/Primary/39", (route) => route.fulfill({ body: "Last link opened." }));
  await page.setViewportSize({ width: 933, height: 440 });

  await page.goto("/notes/storage?beside=inbox");
  const selector = (side) => `caffold-note-document[data-note-side="${side}"] caffold-markdown-preview`;
  await expect(page.locator(selector("secondary")).getByRole("link", { name: "Companion 00" })).toBeVisible();
  const initial = await workspaceOcclusionTargets(page.locator(selector("primary")));
  const companion = await workspaceOcclusionTargets(page.locator(selector("secondary")));
  expect(initial.covered.length).toBeGreaterThan(0);
  expect(companion.covered).toEqual([]);

  const dialog = await enterActionHints(page);
  for (const label of initial.covered) await expect(dialog.getByLabel(new RegExp(` — ${label}$`))).toHaveCount(0);
  const retained = await dialog.locator("button[data-action-hint-code]").evaluateAll((badges) => badges.filter((badge) => badge.getAttribute("aria-label").includes("Companion")).map((badge) => ({ code: badge.dataset.actionHintCode, label: badge.getAttribute("aria-label") })));
  expect(retained.length).toBe(companion.clear.length);
  await captureReviewScreenshot(page, testInfo, "floating-markdown-hints");

  await page.locator(selector("primary")).evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(dialog.getByLabel(/ — Open Primary /)).toHaveCount(0);
  for (const { code, label } of retained) await expect(dialog.locator(`[data-action-hint-code="${code}"]`)).toHaveAttribute("aria-label", label);

  await page.keyboard.press("Escape");
  await enterActionHints(page);
  const last = dialog.getByLabel(/Open Primary 39 in a new tab$/);
  await expect(last).toBeVisible();
  const opened = page.waitForEvent("popup");
  await page.keyboard.type((await last.getAttribute("data-action-hint-code")).toLowerCase());
  const popup = await opened;
  await expect(popup).toHaveURL("https://example.com/Primary/39");
  await popup.close();
});

test("Notes action paint gaps and hit targets match the compact toolbar across Interface scales", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await stubNotes(page);
  await page.setViewportSize({ width: 736, height: 440 });
  await page.goto("/notes/storage");

  const actionGeometry = async (selector) => page.locator(selector).evaluate((element) => {
    // A button may sit in the shadow root of a component among the actions.
    const collect = (root) => [...root.children].flatMap((child) =>
      child.localName === "button" ? [child] : collect(child.shadowRoot ?? child));
    const buttons = collect(element).filter((button) => button.getBoundingClientRect().width > 0);
    const [first, second] = buttons;
    const a = first.getBoundingClientRect(), b = second.getBoundingClientRect();
    const aPaint = getComputedStyle(first, "::before"), bPaint = getComputedStyle(second, "::before");
    return { hitGap: b.left - a.right, paintGap: b.left + Number.parseFloat(bPaint.left) - (a.right - Number.parseFloat(aPaint.right)), hitHeight: a.height };
  });

  const navigation = page.locator("caffold-task-workspace-navigation");
  await expect(documentPane(page, "primary").locator("caffold-markdown-preview h1")).toHaveText("Storage");
  // Font-dependent widths belong to the floating-tab sizing test above.
  const settingsModule = await importPageModule(page, "/assets/settings.js");

  for (const scale of [90, 100, 120]) {
    await settingsModule.evaluate((settings, scale) => {
      settings.setAppearanceRangeSetting("interfaceScalePercent", scale);
    }, scale);
    const expectedGap = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.width = "var(--interface-toolbar-gap)";
      document.body.append(probe);
      const gap = Number.parseFloat(getComputedStyle(probe).width);
      probe.remove();
      return gap;
    });

    await page.setViewportSize({ width: 933, height: 440 });
    await navigation.getByRole("button", { name: "Tasks", exact: true }).click();
    await expect(page.locator("caffold-task-navigator .switcher-button")).toBeVisible();
    const toolbar = await actionGeometry(".task-list-primary-actions");
    expect(toolbar.paintGap).toBeGreaterThanOrEqual(expectedGap - 0.05);

    // Tasks hides the workspace tabs when its detail fills a narrow viewport.
    await navigation.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/storage$/);
    await page.setViewportSize({ width: 736, height: 440 });
    await expect(documentPane(page, "primary").locator("caffold-markdown-preview h1")).toHaveText("Storage");
    await expect(documentPane(page, "primary").getByRole("button", { name: "Note details", exact: true })).toBeVisible();
    const normal = await actionGeometry('caffold-note-document[data-note-side="primary"] .note-document-actions');
    expect(normal.paintGap).toBeCloseTo(toolbar.paintGap, 1);
    expect(normal.hitGap).toBeGreaterThanOrEqual(0);
    expect(normal.hitHeight).toBeCloseTo(toolbar.hitHeight, 1);

    await documentPane(page, "primary").locator(".note-document-split").click();
    await page.locator("caffold-notes-workspace > caffold-notes-navigator").getByRole("button", { name: "Inbox", exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/storage\?beside=inbox$/);
    await expect(documentPane(page, "secondary").locator("caffold-markdown-preview h1")).toHaveText("Inbox");
    await expect(documentPane(page, "secondary").getByRole("button", { name: "Note details", exact: true })).toBeVisible();
    const paired = await actionGeometry('caffold-note-document[data-note-side="secondary"] .note-document-actions');
    expect(paired.paintGap).toBeCloseTo(normal.paintGap, 1);
    expect(paired.hitGap).toBeGreaterThanOrEqual(0);
    expect(paired.hitHeight).toBeCloseTo(normal.hitHeight, 1);
    if (scale === 100) await captureReviewScreenshot(page, testInfo, "notes-action-gaps");
    await documentPane(page, "secondary").locator(".note-document-close").click();
    await expect(page).toHaveURL(/\/notes\/storage$/);
  }
});

test("floating navigation shadows scale with the interface and theme, and are the same on a phone", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await stubNotes(page);
  await page.setViewportSize({ width: 736, height: 440 });
  await page.goto("/notes");
  await expect(treeNames(page)).toHaveText(["Projects", "Inbox"]);
  const navigation = page.locator("caffold-task-workspace-navigation");
  await expect(navigation).toBeVisible();
  const settingsModule = await importPageModule(page, "/assets/settings.js");

  const shadow = () => navigation.evaluate((element) => {
    const root = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const value = getComputedStyle(element).boxShadow;
    return {
      lengths: [...value.matchAll(/(-?[\d.]+)px/g)].map((match) => Math.round(Number(match[1]) / root * 16)),
      colors: value.match(/rgba?\([^)]*\)/g),
    };
  });
  const drawn = {};
  for (const [scale, theme] of [[90, "light"], [120, "light"], [120, "dark"]]) {
    await settingsModule.evaluate((settings, { scale, theme }) => {
      settings.setAppearanceRangeSetting("interfaceScalePercent", scale);
      settings.setThemeMode(theme);
    }, { scale, theme });
    drawn[`${theme} ${scale}`] = await shadow();
    if (scale === 120) await captureReviewScreenshot(page, testInfo, `floating-shadow-${theme}`);
  }
  expect(Math.max(...drawn["light 90"].lengths)).toBeGreaterThan(0);
  expect(drawn["light 120"]).toEqual(drawn["light 90"]);
  expect(drawn["dark 120"].colors).not.toEqual(drawn["light 120"].colors);

  await page.setViewportSize({ width: 390, height: 440 });
  await expect(navigation).toBeVisible();
  expect(await shadow()).toEqual(drawn["dark 120"]);
});
