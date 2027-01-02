import { expect, test } from "@playwright/test";
import { actionHintDialog, waitForActionHintTarget } from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import { captureReviewScreenshot } from "../support/task-fixtures.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import { installTaskReviewFixture } from "../support/task-review-fixture.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

// Longer than any screen here, with every fifth line blank.
const LONG_FILE = Array.from({ length: 300 }, (_, index) =>
  index % 5 === 4 ? "" : `${"    ".repeat(index % 4)}let value_${index} = compute(${index});`,
);

test("the minimap's button, between Wrap and File details, shows and hides it over the code's corner", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await serveFiles(page, {
    "planner.rs": { lines: LONG_FILE, lineChanges: { added: [[20, 60]], removedAfter: [150] } },
  });
  const viewer = await openSource(page);
  const map = viewer.locator("caffold-code-minimap");
  const button = viewer.getByRole("button", { name: "Minimap", exact: true });

  await expect(button).toBeEnabled();
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await expect(map).toHaveCount(0);

  const actions = () =>
    viewer.locator(".viewer-actions").evaluate((row) =>
      [...row.children].map((child) => child.classList[0] ?? child.localName),
    );
  await expect.poll(actions).toEqual([
    "viewer-change-control",
    "viewer-wrap-button",
    "viewer-minimap-button",
    "caffold-file-details",
  ]);

  await button.click();
  await expect(map).toBeVisible();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await captureReviewScreenshot(page, testInfo, "code-minimap");

  // It stands as far from the top as from the right edge, over at most 60% of
  // the code's height.
  const code = await viewer.locator("caffold-code-viewer").boundingBox();
  const box = await map.boundingBox();

  expect(box.width).toBe(96);
  expect(box.y - code.y).toBeGreaterThan(0);
  expect(code.x + code.width - box.x - box.width).toBeCloseTo(box.y - code.y, 1);
  expect(box.height).toBeLessThanOrEqual(code.height * 0.6);

  await button.click();
  await expect(map).toHaveCount(0);
  await expect(button).toHaveAttribute("aria-pressed", "false");
});

test("the minimap's choice holds after a reload, and every file viewer on the page follows it", { tag: "@server-changes" }, async ({
  page,
}) => {
  await serveFiles(page, { "planner.rs": { lines: LONG_FILE } });
  const viewer = await openSource(page);

  await viewer.getByRole("button", { name: "Minimap", exact: true }).click();
  await expect(viewer.locator("caffold-code-minimap")).toBeVisible();

  await page.reload();
  await expect(viewer.locator("caffold-code-minimap")).toBeVisible();

  await page.evaluate((content) => {
    const other = document.createElement("caffold-review-file-viewer");
    other.id = "other";
    other.style.cssText = "display: block; position: fixed; inset: 0; z-index: 2147483647;";
    document.body.append(other);
    other.setFile({ path: "src/other.rs", content });
  }, LONG_FILE.join("\n"));
  const other = page.locator("#other");
  await expect(other.locator("caffold-code-minimap")).toBeVisible();

  await other.getByRole("button", { name: "Minimap", exact: true }).click();
  await expect(other.locator("caffold-code-minimap")).toHaveCount(0);
  await expect(viewer.locator("caffold-code-minimap")).toHaveCount(0);
});

test("pressing the minimap and dragging along it brings the code at the pointer", { tag: ["@desktop", "@phone"] }, async ({
  page,
  hasTouch,
}) => {
  await serveFiles(page, { "planner.rs": { lines: LONG_FILE } });
  const viewer = await openSource(page);
  await viewer.getByRole("button", { name: "Minimap", exact: true }).click();

  const map = viewer.locator("caffold-code-minimap");
  await expect(map).toBeVisible();
  const box = await map.boundingBox();
  const x = box.x + box.width / 2;
  const middle = box.y + box.height / 2;

  if (hasTouch) {
    await page.touchscreen.tap(x, middle);
  } else {
    await page.mouse.click(x, middle);
  }
  await expect.poll(async () => {
    const { first, last } = await linesInView(viewer);
    return Math.abs((first + last) / 2 - LONG_FILE.length / 2);
  }).toBeLessThanOrEqual(2);

  await drag(page, hasTouch, { x, y: middle }, { x, y: box.y + box.height + 40 });
  await expect.poll(async () => (await linesInView(viewer)).last).toBe(LONG_FILE.length);

  await drag(page, hasTouch, { x, y: middle }, { x, y: box.y - 20 });
  await expect.poll(async () => (await linesInView(viewer)).first).toBe(1);

  // The part in view follows the code when it scrolls on its own, from one end
  // of the map, inside its 8px edge, to the other.
  const region = map.locator(".view");
  await expect.poll(async () => (await region.boundingBox()).y - box.y).toBeLessThan(9);

  await viewer.locator("caffold-code-viewer .code-lines").evaluate((scroller) => {
    scroller.scrollTop = scroller.scrollHeight;
  });
  await expect.poll(async () => {
    const { y, height } = await region.boundingBox();
    return box.y + box.height - y - height;
  }).toBeLessThan(9);
});

test("the wheel over the minimap scrolls the code", { tag: "@desktop" }, async ({
  page,
}) => {
  await serveFiles(page, { "planner.rs": { lines: LONG_FILE } });
  const viewer = await openSource(page);
  await viewer.getByRole("button", { name: "Minimap", exact: true }).click();

  await viewer.locator("caffold-code-minimap").hover();
  await page.mouse.wheel(0, 400);

  await expect.poll(async () => (await linesInView(viewer)).first).toBeGreaterThan(5);
});

test("the minimap is off where nothing scrolls and in Diff, and returns with the choice kept", { tag: "@server-steady" }, async ({
  page,
}) => {
  await serveFiles(page, {
    "planner.rs": { lines: LONG_FILE },
    "example.rs": { lines: ["fn plan() {", "}"] },
  });
  const viewer = await openSource(page);
  const map = viewer.locator("caffold-code-minimap");
  const button = viewer.getByRole("button", { name: "Minimap", exact: true });
  const open = (name) =>
    page
      .locator(`caffold-file-navigator button[data-file-tree-path="src/${name}"]`)
      .click();

  await button.click();
  await expect(map).toBeVisible();

  await open("example.rs");
  await expect(viewer.locator("caffold-code-viewer .code-row")).toHaveCount(2);
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await expect(map).toBeHidden();

  await open("planner.rs");
  await expect(map).toBeVisible();
  await expect(button).toBeEnabled();

  // A window grown past the last line shows the whole file.
  const size = page.viewportSize();
  await page.setViewportSize({ width: size.width, height: 9000 });
  await expect(button).toBeDisabled();
  await expect(map).toBeHidden();

  await page.setViewportSize(size);
  await expect(map).toBeVisible();

  const place = await button.boundingBox();
  await viewer.getByRole("button", { name: "Diff", exact: true }).click();
  await expect(viewer.locator("caffold-diff-viewer")).toBeVisible();
  await expect(button).toBeDisabled();
  await expect(map).toHaveCount(0);
  expect(await button.boundingBox()).toEqual(place);

  await viewer.getByRole("button", { name: "Source", exact: true }).click();
  await expect(map).toBeVisible();
  await expect(button).toHaveAttribute("aria-pressed", "true");
});

test("the minimap draws the rows on screen, wrapped ones included, and marks additions and removals", { tag: "@server-steady" }, async ({
  page,
}) => {
  // Seven lines fit one screen until their text wraps past it.
  const wide = Array.from({ length: 7 }, (_, index) => `${index} ${"wide ".repeat(250)}`.trim());
  await serveFiles(page, {
    "planner.rs": { lines: wide, lineChanges: { added: [[2, 2]], removedAfter: [1, 6] } },
  });
  const viewer = await openSource(page);
  const button = viewer.getByRole("button", { name: "Minimap", exact: true });

  await expect(button).toBeDisabled();

  await viewer.getByRole("button", { name: "Wrap code lines" }).click();
  await expect(button).toBeEnabled();

  await button.click();
  const map = viewer.locator("caffold-code-minimap");
  await expect(map).toBeVisible();

  const rows = await viewer.locator("caffold-code-viewer").evaluate((codeViewer) => {
    const root = codeViewer.shadowRoot;
    const lineHeight = Number.parseFloat(
      getComputedStyle(root.querySelector(".code-lines")).lineHeight,
    );

    return [...root.querySelectorAll(".code-row")].map((row) =>
      Math.round(row.getBoundingClientRect().height / lineHeight),
    );
  });
  const total = rows.reduce((sum, count) => sum + count, 0);

  expect(rows[1]).toBeGreaterThan(1);
  await expect(map.locator("g")).toHaveCount(total);
  await expect(map.locator(".band")).toHaveCount(rows[1]);

  // A removal stands between the bars and right of them, above an added line
  // that took the removed one's place as well.
  const removals = map.locator(".removal");
  await expect(removals).toHaveCount(2);

  const box = await map.boundingBox();
  const bars = map.locator("g > :last-child");
  for (const [index, rowsAbove] of [rows[0], total - rows[6]].entries()) {
    const removal = await removals.nth(index).boundingBox();
    const above = await bars.nth(rowsAbove - 1).boundingBox();
    const below = await bars.nth(rowsAbove).boundingBox();

    expect(removal.y + removal.height / 2).toBeCloseTo((above.y + above.height + below.y) / 2, 1);
    expect(removal.x).toBeGreaterThanOrEqual(above.x + above.width);
    expect(removal.x + removal.width).toBeCloseTo(box.x + box.width - 1, 1);
  }

  await viewer.getByRole("button", { name: "Stop wrapping code lines" }).click();
  await expect(button).toBeDisabled();
  await expect(map).toBeHidden();
});

test("G leaves out only the names the minimap covers", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installRustServer(page);
  const names = Array.from({ length: 90 }, (_, index) => `n${index}`).join(" + ");
  await serveFiles(page, { "planner.rs": { lines: [names, ...LONG_FILE] } });
  const viewer = await openSource(page);

  await viewer.getByRole("button", { name: "Minimap", exact: true }).click();
  const map = viewer.locator("caffold-code-minimap");
  await expect(map).toBeVisible();
  await waitForActionHintTarget(page, "n0, line 1");

  const box = await map.boundingBox();
  const first = viewer.locator('caffold-code-viewer .code-row[data-line-number="1"] .code-name');
  const covered = await first.evaluateAll(
    (elements, { left, right }) =>
      elements
        .filter((name) => {
          const rect = name.getBoundingClientRect();
          return rect.left >= left && rect.right <= right;
        })
        .map((name) => name.textContent),
    { left: box.x, right: box.x + box.width },
  );
  expect(covered.length).toBeGreaterThan(0);

  await page
    .locator(".task-workspace-surface")
    .evaluate((surface) => surface.focus({ preventScroll: true }));
  await page.keyboard.press("g");

  const dialog = actionHintDialog(page);
  await expect(dialog.getByLabel(/ — n0, line 1$/)).toBeVisible();
  for (const name of covered) {
    await expect(dialog.getByLabel(new RegExp(` — ${name}, line 1$`))).toHaveCount(0);
  }
});

test("the minimap stays over the lines' right ends when the page reads from the right", { tag: "@server-steady" }, async ({
  page,
}) => {
  await serveFiles(page, { "planner.rs": { lines: LONG_FILE } });
  const viewer = await openSource(page);

  await viewer.getByRole("button", { name: "Minimap", exact: true }).click();
  const map = viewer.locator("caffold-code-minimap");
  await expect(map).toBeVisible();

  await setPageDisplayLocale(page, "ar");
  await expect(viewer.getByRole("button", { name: "الخريطة المصغّرة" })).toBeVisible();

  const code = await viewer.locator("caffold-code-viewer").boundingBox();
  const box = await map.boundingBox();
  expect(code.x + code.width - box.x - box.width).toBeCloseTo(box.y - code.y, 1);
});

// Answers each file of the Task's folder with the lines and changes given.
async function serveFiles(page, files) {
  await page.route(/\/api\/file(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const path = url.searchParams.get("path");
    const name = path.split("/").at(-1);
    const { lines, lineChanges = null } = files[name];
    const content = lines.join("\n");

    return route.fulfill({
      json: {
        path,
        name,
        size: content.length,
        modifiedMs: 1_700_000_000_000,
        language: "Rust",
        content,
        syntaxSpans: null,
        lineChanges: url.searchParams.get("base") ? lineChanges : null,
      },
    });
  });
}

// Opens planner.rs, a file the Task changed, in its Review as Source.
async function openSource(page) {
  await installTaskReviewFixture(page);
  const taskScenario = await installTaskLoopFixture(page);
  await taskScenario.seedCompletedTask();

  await page.goto(`/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=planner.rs`);
  const viewer = page.locator("caffold-task-review caffold-review-file-viewer");
  await expect(viewer.locator("caffold-code-viewer .code-row").first()).toBeVisible();
  return viewer;
}

// Names are pressable, and take hints, where a language server answers.
async function installRustServer(page) {
  await page.route(/\/api\/language-servers\/repository(?:\/check)?(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        path: "src",
        enabled: true,
        servers: [
          {
            repositoryPath: "src",
            language: "rust",
            languageName: "Rust",
            extensions: ["rs"],
            serverName: "rust-analyzer",
            state: "ready",
          },
        ],
      },
    }),
  );
}

// The first and last line in view.
function linesInView(viewer) {
  return viewer.locator("caffold-code-viewer").evaluate((codeViewer) => {
    const root = codeViewer.shadowRoot;
    const scroller = root.querySelector(".code-lines");
    const top = scroller.getBoundingClientRect().top;
    const bottom = top + scroller.clientHeight;

    const rows = [...root.querySelectorAll(".code-row")];
    const inView = rows.filter((row) => {
      const rect = row.getBoundingClientRect();
      const middle = (rect.top + rect.bottom) / 2;
      return middle > top && middle < bottom;
    });

    return {
      first: Number(inView[0].dataset.lineNumber),
      last: Number(inView.at(-1).dataset.lineNumber),
    };
  });
}

async function drag(page, hasTouch, from, to) {
  if (!hasTouch) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
    return;
  }

  const client = await page.context().newCDPSession(page);
  const touch = (type, touchPoints) =>
    client.send("Input.dispatchTouchEvent", { type, touchPoints });

  await touch("touchStart", [from]);
  await touch("touchMove", [{ x: to.x, y: (from.y + to.y) / 2 }]);
  await touch("touchMove", [to]);
  await touch("touchEnd", []);

  await client.detach();
}
