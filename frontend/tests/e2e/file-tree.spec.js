import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { importPageModule } from "./support/page-modules.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("file icons keep their shapes when their descriptions switch to Korean", { tag: "@server-changes" }, async ({ page }) => {
  let displayLocale = "en";
  await page.route("**/api/server/settings", (route) => {
    if (route.request().method() === "PATCH") displayLocale = route.request().postDataJSON().displayLocale;
    return route.fulfill({ json: { name: "Caffold", icon: "default", icons: [], displayLocale } });
  });
  await page.goto("/settings/display-language");
  await importPageModule(page, "/assets/components/file-tree.js");
  await page.evaluate(() => {
    const tree = document.createElement("caffold-file-tree");
    tree.id = "localized-icons";
    document.body.append(tree);
    tree.setModel({ entityKey: "files", nodes: [
      { key: "folder", kind: "directory", name: "Original folder" },
      { key: "link", kind: "symlink", name: "Original link" },
      { key: "schema", kind: "file", name: "schema.sql" },
      { key: "file", kind: "file", name: "data.bin" },
    ] });
  });

  const icons = page.locator("#localized-icons .entry-icon");
  const shapes = () => icons.locator("svg").evaluateAll((nodes) => nodes.map((svg) => svg.innerHTML));
  await expect(icons.locator("svg")).toHaveCount(4);
  const englishShapes = await shapes();
  expect(new Set(englishShapes).size).toBe(4);

  await page.getByRole("radio", { name: "한국어" }).check();
  await expect(page.locator("#localized-icons").getByTitle("디렉터리", { exact: true })).toHaveCount(1);
  await expect(page.locator("#localized-icons").getByTitle("SQL 파일", { exact: true })).toHaveCount(1);
  expect(await shapes()).toEqual(englishShapes);
});

test("reorders existing rows while preserving structural and reconciled state", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  const result = await page.evaluate(async () => {
    await import("/assets/components/file-tree.js");
    const { setFileSortMode } = await import("/assets/settings.js");
    const ready = (nodes) => ({ status: "ready", nodes });
    const tree = document.createElement("caffold-file-tree");
    tree.setAttribute("aria-label", "Ordering contract tree");
    document.body.append(tree);

    const nodes = [
      {
        key: "group:unstaged",
        kind: "group",
        name: "Unstaged",
        order: 1,
        children: ready([
          {
            key: "directory:error",
            kind: "directory",
            name: "Error",
            expandedByDefault: true,
            children: { status: "error", message: "Unable to load Error" },
          },
          { key: "file:zebra", kind: "file", name: "Zebra" },
        ]),
      },
      {
        key: "parent",
        kind: "directory",
        name: "..",
        variant: "parent",
      },
      {
        key: "group:staged",
        kind: "group",
        name: "Staged",
        order: 0,
        children: ready([
          {
            key: "directory:beta",
            kind: "directory",
            name: "beta",
            expandedByDefault: true,
            children: { status: "loading", message: "Loading beta" },
          },
          { key: "file:zeta", kind: "file", name: "Zeta" },
          { key: "file:aardvark", kind: "file", name: "aardvark" },
          { key: "file:readme-lower", kind: "file", name: "readme" },
          { key: "file:readme-upper", kind: "file", name: "README" },
          { key: "symlink:alpha", kind: "symlink", name: "alpha" },
        ]),
      },
    ];
    tree.setModel({
      entityKey: "ordering-contract",
      nodes,
      selectedKey: "file:zeta",
    });

    const rowKeys = (target) => [
      ...target.shadowRoot.querySelectorAll(".file-tree-rows > li"),
    ].map((row) => row.dataset.fileTreeRowKey);

    const selectedRow = tree.rowForKey("file:zeta");
    const selectedButton = selectedRow.querySelector("button");
    selectedRow.contractMarker = "retained-row";
    selectedButton.contractMarker = "retained-button";
    selectedButton.focus();
    const loadingPhrase = () =>
      tree.rowForKey("directory:beta:children-state").querySelector("caffold-loading-text");
    const phrase = loadingPhrase();

    const foldersFirst = rowKeys(tree);
    setFileSortMode("name");
    await tree.updateComplete;
    const byName = rowKeys(tree);

    const overrideTree = document.createElement("caffold-file-tree");
    overrideTree.setAttribute("file-sort-mode", "folders-first");
    document.body.append(overrideTree);
    overrideTree.setModel({
      entityKey: "ordering-override",
      nodes: [
        { key: "override:file", kind: "file", name: "aardvark" },
        { key: "override:directory", kind: "directory", name: "beta" },
      ],
    });
    await overrideTree.updateComplete;

    return {
      foldersFirst,
      byName,
      override: rowKeys(overrideTree),
      sameRow:
        tree.rowForKey("file:zeta") === selectedRow &&
        selectedRow.contractMarker === "retained-row",
      sameButton:
        tree.rowForKey("file:zeta").querySelector("button") === selectedButton &&
        selectedButton.contractMarker === "retained-button",
      focusPreserved: tree.shadowRoot.activeElement === selectedButton,
      selectionPreserved:
        tree.selectedKey === "file:zeta" &&
        selectedButton.getAttribute("aria-current") === "true",
      expansionPreserved:
        tree.isExpanded("directory:beta") &&
        tree.isExpanded("directory:error"),
      entityPreserved: tree.entityKey === "ordering-contract",
      // Its owner waited before adding the row, so the phrase shows at once,
      // and moving the row keeps it from starting over.
      loadingPhrase: {
        immediate: phrase.hasAttribute("immediate"),
        text: phrase.textContent,
        preserved: loadingPhrase() === phrase,
      },
      errorPhrase: tree.rowForKey("directory:error:children-state").textContent,
      errorIsPlainText: !tree
        .rowForKey("directory:error:children-state")
        .querySelector("caffold-loading-text"),
    };
  });

  expect(result.foldersFirst).toEqual([
    "parent",
    "group:staged",
    "directory:beta",
    "directory:beta:children-state",
    "file:aardvark",
    "file:readme-lower",
    "file:readme-upper",
    "file:zeta",
    "symlink:alpha",
    "group:unstaged",
    "directory:error",
    "directory:error:children-state",
    "file:zebra",
  ]);
  expect(result.byName).toEqual([
    "parent",
    "group:staged",
    "file:aardvark",
    "symlink:alpha",
    "directory:beta",
    "directory:beta:children-state",
    "file:readme-upper",
    "file:readme-lower",
    "file:zeta",
    "group:unstaged",
    "directory:error",
    "directory:error:children-state",
    "file:zebra",
  ]);
  expect(result.override).toEqual(["override:directory", "override:file"]);
  expect(result).toEqual(expect.objectContaining({
    sameRow: true,
    sameButton: true,
    focusPreserved: true,
    selectionPreserved: true,
    expansionPreserved: true,
    entityPreserved: true,
    loadingPhrase: { immediate: true, text: "Loading beta", preserved: true },
    errorPhrase: "Unable to load Error",
    errorIsPlainText: true,
  }));
});

test("scrolls long names towards the file tree's own inline end", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/settings/files");
  const offsets = await page.evaluate(async () => {
    await import("/assets/components/file-tree.js");
    const { setFileTreeDirection } = await import("/assets/settings.js");
    const tree = document.createElement("caffold-file-tree");
    tree.useDirectionSetting = true;
    tree.style.width = "160px";
    document.body.append(tree);
    tree.setModel({
      nodes: [{
        key: "long",
        kind: "file",
        name: "a-long-configuration-file-name-for-checking-horizontal-scroll.ts",
      }],
    });
    const scrollport = tree.scroller();

    scrollport.scrollLeft = scrollport.scrollWidth;
    const ltr = scrollport.scrollLeft;
    setFileTreeDirection("rtl");
    await tree.updateComplete;
    scrollport.scrollLeft = -scrollport.scrollWidth;
    return { ltr, rtl: scrollport.scrollLeft };
  });

  expect(offsets.ltr).toBeGreaterThan(0);
  expect(offsets.rtl).toBeLessThan(0);
});

for (const [language, themeMode] of [["en", "light"], ["en", "dark"], ["ar", "light"], ["ar", "dark"]]) {
  test(`draws ${language} ${themeMode} tree guides from each directory's icon to its last child`, { tag: ["@desktop", "@phone"] }, async ({
    page,
  }) => {
    await page.goto("/settings/files");
    await page.evaluate(async ({ language, themeMode }) => {
      await import("/assets/components/file-tree.js");
      const { warmIcons } = await import("/assets/components/icons.js");
      await warmIcons();
      const { setFileTreeDirection, setThemeMode } = await import("/assets/settings.js");
      const { applyDisplayLocale } = await import("/assets/localization.js");
      applyDisplayLocale(language);
      setThemeMode(themeMode);
      setFileTreeDirection(language === "ar" ? "ltr" : "rtl");

      const ready = (nodes) => ({ status: "ready", nodes });

      const directory = (name, children) => ({
        key: `directory:${name}`,
        kind: "directory",
        name,
        expandedByDefault: true,
        children,
      });

      const file = (name, status) => ({ key: `file:${name}`, kind: "file", name, status });

      const fixture = document.createElement("div");
      fixture.style.background = "var(--surface)";
      const changes = document.createElement("caffold-file-tree");
      changes.useDirectionSetting = true;
      const files = document.createElement("caffold-file-tree");
      fixture.append(changes, files);
      document.body.replaceChildren(fixture);

      changes.setModel({
        entityKey: "indent-guides-changes",
        statusColumn: true,
        selectedKey: "file:code-block.js",
        nodes: [
          {
            key: "group:unstaged",
            kind: "group",
            name: "Unstaged",
            children: ready([
              directory("frontend", ready([
                directory("components", ready([
                  directory("conversation", ready([file("code-block.js", "M")])),
                  file("dialog.js", "A"),
                ])),
                directory("styles", ready([file("layout.css", "M"), file("theme.css", "M")])),
              ])),
              file("README.md", "M"),
            ]),
          },
        ],
      });

      files.setModel({
        entityKey: "indent-guides-files",
        nodes: [
          directory("src", ready([
            directory("lazy", { status: "loading", message: "Loading lazy" }),
            file("index.js"),
          ])),
        ],
      });

      await document.fonts.load(getComputedStyle(changes.shadowRoot.querySelector(".file-tree-entry")).font);
    }, { language, themeMode });

    const viewport = page.viewportSize();
    await page.mouse.move(viewport.width - 1, viewport.height - 1);

    const screenshot = await page.screenshot({
      animations: "disabled",
      caret: "hide",
      scale: "css",
    });

    const guides = await page.evaluate(async (base64) => {
      const bitmap = await createImageBitmap(
        new Blob([Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))]),
      );
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;

      const color = (x, y) => {
        const offset = (y * bitmap.width + Math.floor(x)) * 4;
        return [pixels[offset], pixels[offset + 1], pixels[offset + 2]];
      };

      const contrast = (x, y, background, inlineSign) => Math.max(
        ...[x, x + inlineSign].flatMap((column) =>
          color(column, y).map((channel, index) => Math.abs(channel - background[index]))
        ),
      );

      return Object.fromEntries(
        [...document.querySelectorAll("caffold-file-tree")].flatMap((tree) => {
          const inlineSign = getComputedStyle(tree.scroller()).direction === "rtl" ? -1 : 1;
          const rows = [
            ...tree.shadowRoot.querySelectorAll(".file-tree-rows > li:not(.file-tree-group)"),
          ].map((row) => ({
            row,
            depth: Number(
              (row.querySelector(":scope > button") ?? row).style.getPropertyValue("--tree-depth"),
            ),
          }));

          const iconCenters = [];
          for (const { row, depth } of rows) {
            const icon = row.querySelector(".file-tree-icon")?.getBoundingClientRect();
            if (icon) {
              iconCenters[depth] ??= icon.left + icon.width / 2;
            }
          }
          const columns = iconCenters.slice(0, Math.max(...rows.map(({ depth }) => depth)));
          const indent = columns[1] - columns[0];
          const betweenGuides = columns[0] + indent / 2;

          return rows.map(({ row, depth }) => {
            const rect = row.getBoundingClientRect();
            const [top, bottom] = [Math.ceil(rect.top) + 1, Math.floor(rect.bottom) - 2].map((y) => {
              const background = color(betweenGuides, y);
              return columns.map((x) => contrast(x, y, background, inlineSign) >= 6);
            });

            const branchX = (depth > 0 ? columns[depth - 1] : columns[0] - indent) + 4 * inlineSign;
            const branchBackground = color(branchX, Math.ceil(rect.top) + 1);
            const middle = Math.floor(rect.top + rect.height / 2);
            const result = {
              columns: top.map((guide, index) => (guide === bottom[index] ? guide : "partial")),
              branch: [middle - 1, middle, middle + 1].some((y) =>
                contrast(branchX, y, branchBackground, inlineSign) >= 6
              ),
            };

            const directory = row.querySelector(':scope > button[aria-expanded="true"]');
            if (directory) {
              const icon = directory.querySelector(".entry-icon-svg").getBoundingClientRect();
              let guideTop = Math.ceil(rect.bottom) + 1;
              while (contrast(columns[depth], guideTop - 1, color(betweenGuides, guideTop - 1), inlineSign) >= 6) {
                guideTop -= 1;
              }
              result.start = Math.abs(guideTop - icon.bottom) <= 1;
            }
            return [row.dataset.fileTreeRowKey, result];
          });
        }),
      );
    }, screenshot.toString("base64"));

    expect(guides).toEqual({
      "directory:frontend": { columns: ["partial", false, false], branch: false, start: true },
      "directory:components": { columns: [true, "partial", false], branch: true, start: true },
      "directory:conversation": { columns: [true, true, "partial"], branch: true, start: true },
      "file:code-block.js": { columns: [true, true, "partial"], branch: true },
      "file:dialog.js": { columns: [true, "partial", false], branch: true },
      "directory:styles": { columns: ["partial", "partial", false], branch: true, start: true },
      "file:layout.css": { columns: [false, true, false], branch: true },
      "file:theme.css": { columns: [false, "partial", false], branch: true },
      "file:README.md": { columns: [false, false, false], branch: false },
      "directory:src": { columns: ["partial", false], branch: false, start: true },
      "directory:lazy": { columns: [true, "partial"], branch: true, start: true },
      "directory:lazy:children-state": { columns: [true, "partial"], branch: true },
      "file:index.js": { columns: ["partial", false], branch: true },
    });
  });
}

for (const [language, statusColumn] of [["en", false], ["en", true], ["ar", false], ["ar", true]]) {
  test(`places an ${language} status row's message below its folder's name${statusColumn ? " beside a status column" : ""}`, { tag: ["@desktop", "@phone"] }, async ({
    page,
  }) => {
    await page.goto("/settings/files");
    const offsets = await page.evaluate(async ({ language, statusColumn }) => {
      await import("/assets/components/file-tree.js");
      const { applyDisplayLocale } = await import("/assets/localization.js");
      applyDisplayLocale(language);

      const directory = (name, children) => ({
        key: `directory:${name}`,
        kind: "directory",
        name,
        expandedByDefault: true,
        children,
      });

      const tree = document.createElement("caffold-file-tree");
      document.body.replaceChildren(tree);
      tree.setModel({
        entityKey: "status-rows",
        statusColumn,
        nodes: [
          directory("loading", { status: "loading", message: "Loading..." }),
          directory("unreadable", { status: "error", message: "Unable to load directory." }),
          { key: "status:top", kind: "status", name: "No matching folders." },
        ],
      });

      const rows = [...tree.shadowRoot.querySelectorAll(".file-tree-status")];
      await Promise.all(
        [rows[0], rows[0].querySelector(".file-tree-status-message")].map((element) =>
          document.fonts.load(getComputedStyle(element).font)
        ),
      );

      const entry = (key) => tree.shadowRoot.querySelector(`[data-file-tree-key="${key}"]`);
      const rightToLeft = document.documentElement.dir === "rtl";
      const inlineStart = (rect) => rightToLeft ? rect.right : rect.left;
      const nameStart = (key) => inlineStart(entry(key).querySelector(".file-tree-name").getBoundingClientRect());

      return Object.fromEntries(rows.map((row) => {
        const message = document.createRange();
        message.selectNodeContents(row.lastChild);
        const text = message.getBoundingClientRect();
        const rect = row.getBoundingClientRect();

        const parentKey = row.dataset.fileTreeParentKey;
        const icon = parentKey ? entry(parentKey).querySelector(".file-tree-icon").getBoundingClientRect() : null;
        const stemStyles = getComputedStyle(row.querySelector(".file-tree-guides"), "::before");
        const stemInset = Number.parseFloat(stemStyles.insetInlineStart);
        const stem = inlineStart(rect) + (rightToLeft ? -stemInset : stemInset);
        return [row.dataset.fileTreeRowKey, {
          // The branch guide is drawn at the middle of the row.
          guide: text.top + text.height / 2 - (rect.top + rect.height / 2),
          // A message under a folder starts below that folder's name; a
          // top-level one keeps the top-level name column.
          column: inlineStart(text) - nameStart(parentKey ?? "directory:loading"),
          // The branch comes down from the middle of the folder's icon.
          stem: icon ? stem - (icon.left + icon.width / 2) : 0,
        }];
      }));
    }, { language, statusColumn });

    expect(Object.keys(offsets).sort()).toEqual([
      "directory:loading:children-state",
      "directory:unreadable:children-state",
      "status:top",
    ]);
    expect(Object.entries(offsets).filter(([, { guide, column, stem }]) =>
      Math.abs(guide) > 0.5 || Math.abs(column) > 0.5 || Math.abs(stem) > 0.5
    )).toEqual([]);
  });
}

test("shows a closed directory's letter in the status column and leaves an open one's to its rows", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");
  const fileTreeModule = await importPageModule(page, "/assets/components/file-tree.js");
  await fileTreeModule.evaluate(({ buildFileTreeNodes }) => {
    const change = (path, status) => ({ key: path, kind: "file", path, status });
    const nodes = buildFileTreeNodes([
      change("voice/model.ts", "A"),
      change("voice/recorder.ts", "A"),
      change("app.ts", "M"),
    ]);
    const changes = document.createElement("caffold-file-tree");
    changes.id = "changes";
    const files = document.createElement("caffold-file-tree");
    files.id = "files";
    document.body.replaceChildren(changes, files);
    changes.setModel({ entityKey: "changes", nodes, statusColumn: true });
    files.setModel({ entityKey: "files", nodes });
  });

  const folder = page.locator('#changes button[data-file-tree-path="voice"]');
  const letter = folder.locator(".file-tree-status-code");
  const fileLetter = page.locator('#changes button[data-file-tree-path="app.ts"] .file-tree-status-code');
  const nameLeft = () => folder.locator(".file-tree-name").evaluate((name) => name.getBoundingClientRect().left);
  await expect(folder).toHaveAttribute("aria-label", "Collapse voice");
  await expect(folder).not.toHaveAttribute("data-file-tree-status");
  await expect(letter).toHaveText("");
  const openNameLeft = await nameLeft();

  await folder.click();
  await expect(folder).toHaveAttribute("aria-expanded", "false");
  await expect(folder).toHaveAttribute("aria-label", "Added. Expand voice");
  await expect(folder).toHaveAttribute("data-file-tree-status-tone", "added");
  await expect(letter).toHaveText("A");
  const placement = await letter.evaluate((code, file) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--file-status-added-fg)";
    code.getRootNode().append(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return {
      color: getComputedStyle(code).color === expected,
      column: Math.abs(code.getBoundingClientRect().left - file.getBoundingClientRect().left),
    };
  }, await fileLetter.elementHandle());
  expect(placement).toEqual({ color: true, column: 0 });
  expect(await nameLeft()).toBe(openNameLeft);

  await folder.click();
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await expect(folder).not.toHaveAttribute("data-file-tree-status");
  await expect(letter).toHaveText("");

  const statuslessFolder = page.locator('#files button[data-file-tree-path="voice"]');
  await statuslessFolder.click();
  await expect(statuslessFolder).toHaveAttribute("aria-label", "Expand voice");
  await expect(statuslessFolder.locator(".file-tree-status-code")).toBeHidden();
});

test("draws every folder glyph in the folder color and dims it with a dimmed name", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");
  const icons = await page.evaluate(async () => {
    await import("/assets/components/file-tree.js");
    const { warmIcons } = await import("/assets/components/icons.js");
    await warmIcons();
    const tree = document.createElement("caffold-file-tree");
    document.body.replaceChildren(tree);
    tree.setModel({ entityKey: "files", nodes: [
      { key: "parent", kind: "directory", name: "..", variant: "parent" },
      { key: "folder", kind: "directory", name: "src" },
      { key: "open", kind: "directory", name: "docs", expandedByDefault: true, children: { status: "ready", nodes: [] } },
      { key: "repository", kind: "directory", name: "vendor", git: { isRepoRoot: true } },
      { key: "linked", kind: "directory", name: "shared", isSymlink: true },
      { key: "ignored", kind: "directory", name: "node_modules", ignored: true },
      { key: "hidden", kind: "directory", name: ".cache", hidden: true },
      { key: "blocked", kind: "directory", name: "private", supported: false },
      { key: "file", kind: "file", name: "README.md" },
    ] });
    await tree.updateComplete;

    const probe = document.createElement("span");
    probe.style.color = "var(--tree-folder-icon)";
    tree.shadowRoot.append(probe);
    const folderColor = getComputedStyle(probe).color;
    probe.remove();
    return Object.fromEntries(
      [...tree.shadowRoot.querySelectorAll(".file-tree-entry")].map((row) => {
        const icon = getComputedStyle(row.querySelector(".entry-icon"));
        const tone = icon.color === folderColor ? "folder" : icon.color === getComputedStyle(row).color ? "name" : icon.color;
        return [row.dataset.fileTreeKey, `${tone} ${icon.opacity}`];
      }),
    );
  });

  expect(icons).toEqual({
    parent: "folder 0.55",
    folder: "folder 1",
    open: "folder 1",
    repository: "folder 1",
    linked: "folder 1",
    ignored: "folder 0.55",
    hidden: "folder 0.55",
    blocked: "name 1",
    file: "name 1",
  });
});

test("offers its rows as Action Hints: directories toggle, entries open, the open one stays out", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  await importPageModule(page, "/assets/components/file-tree.js");
  const result = await page.evaluate(() => {
    const tree = document.createElement("caffold-file-tree");
    document.body.append(tree);
    const nodes = [
      {
        key: "src",
        kind: "directory",
        name: "src",
        selectable: false,
        children: [{ key: "src/a.js", kind: "file", name: "a.js" }],
      },
      { key: "folder", kind: "directory", name: "folder", ariaLabel: "Open folder" },
      { key: "current.js", kind: "file", name: "current.js" },
      { key: "locked.js", kind: "file", name: "locked.js", selectable: false },
      { key: "next.js", kind: "file", name: "next.js", ariaLabel: "Show diff for next.js" },
      { key: "plain.js", kind: "file", name: "plain.js" },
      { key: "off.js", kind: "file", name: "off.js", disabled: true },
    ];

    const pull = () => tree.actionHintScope({
      scopeId: "review:files",
      actions: { file: "navigation.file.open", disclosure: "disclosure.toggle" },
    });

    const described = (scope) => scope.targets.map((target) => ({
      id: target.id,
      actionId: target.actionId,
      label: target.label,
      onIcon: target.anchor.classList.contains("file-tree-icon") &&
        target.control.contains(target.anchor),
      clippedByScroll: target.clipRoots.includes(tree.scroller()),
    }));

    tree.setModel({ entityKey: "review", nodes, selectedKey: "current.js" });
    const scope = pull();
    const collapsed = described(scope);
    const scrollRoots = scope.scrollRoots.map((root) => root === tree.scroller());

    tree.shadowRoot.querySelector('[data-file-tree-key="src"]').click();
    const expanded = described(pull())
      .filter(({ id }) => id.includes("src"))
      .map(({ id, label }) => [id, label]);

    tree.setModel({
      entityKey: "picker",
      nodes,
      selectedKey: "current.js",
      listboxLabel: "Folders",
    });
    const listbox = described(pull()).map(({ id }) => id);
    return { collapsed, scrollRoots, expanded, listbox };
  });

  const target = (id, actionId, label) => ({ id: `review:files:${id}`, actionId, label, onIcon: true, clippedByScroll: true });
  expect(result).toEqual({
    collapsed: [
      target("file:folder", "navigation.file.open", "Open folder"),
      target("disclosure:src", "disclosure.toggle", "Expand src"),
      target("file:next.js", "navigation.file.open", "Show diff for next.js"),
      target("file:plain.js", "navigation.file.open", "Open plain.js"),
    ],
    scrollRoots: [true],
    expanded: [
      ["review:files:disclosure:src", "Collapse src"],
      ["review:files:file:src%2Fa.js", "Open a.js"],
    ],
    listbox: [
      "review:files:file:folder",
      "review:files:disclosure:src",
      "review:files:file:current.js",
      "review:files:file:next.js",
      "review:files:file:plain.js",
    ],
  });
});

test("names its scrollport as a Scroll surface after the owner", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  await importPageModule(page, "/assets/components/file-tree.js");
  const surfaces = await page.evaluate(() => {
    const tree = document.createElement("caffold-file-tree");
    document.body.append(tree);
    tree.setModel({ entityKey: "review", nodes: [{ key: "a.js", kind: "file", name: "a.js" }] });
    const described = (scope) => scope.surfaces.map((surface) => ({
      id: surface.id,
      label: surface.label,
      scrollport: surface.scrollport === tree.scroller(),
      axes: surface.axes,
      clipRoots: surface.clipRoots.map((root) => root === tree || root === tree.scroller()),
    }));
    return [
      described(tree.scrollSurfaceScope({ scopeId: "review:files" })),
      described(tree.scrollSurfaceScope({ scopeId: "review:files", label: "Changed files" })),
    ];
  });

  const surface = (label) => ({
    id: "review:files:scroll",
    label,
    scrollport: true,
    axes: ["vertical", "horizontal"],
    clipRoots: [true, true],
  });
  expect(surfaces).toEqual([[surface("Files")], [surface("Changed files")]]);
});

test("the file list offers Refresh files while it shows the button, under the label it shows", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  const labels = await page.evaluate(async () => {
    await import("/assets/components/file-list.js");
    const list = document.createElement("caffold-file-list");
    document.body.append(list);
    list.setDirectory({
      path: "project",
      entries: [{ name: "a.js", path: "project/a.js", kind: "file", supported: true }],
    });

    const refreshTargets = async () => {
      await new Promise(requestAnimationFrame);
      return list.actionHintScope({
        scopeId: "review:files",
        actions: { refresh: "button.activate" },
      }).targets.map((target) => [target.id, target.actionId, target.label]);
    };

    list.setRefreshVisible(false);
    const hidden = await refreshTargets();
    list.setRefreshVisible(true);
    const shown = await refreshTargets();
    list.setRefreshState("unavailable");
    const unavailable = await refreshTargets();
    return { hidden, shown, unavailable };
  });

  expect(labels).toEqual({
    hidden: [],
    shown: [["review:files:refresh", "button.activate", "Refresh files"]],
    unavailable: [[
      "review:files:refresh",
      "button.activate",
      "Live updates unavailable. Refresh manually.",
    ]],
  });
});
