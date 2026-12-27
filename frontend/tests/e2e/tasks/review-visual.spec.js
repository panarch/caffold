import { expect, test } from "@playwright/test";
import { activateActionHint } from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { importPageModule } from "../support/page-modules.js";
import { pngBytes } from "../support/png-fixture.js";
import { floatingConversationRoom } from "../support/task-review-test.js";
import {
  openVisualReview,
  VISUAL_PICTURES,
} from "../support/visual-review-fixture.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

const CARD_BLOB = "1".repeat(40);

test("File details follows the current picture across views and leaves a deletion alone", { tag: "@server-steady" }, async ({ page }) => {
  const reads = [];
  await page.route(/\/api\/download\?/, (route) => {
    const path = new URL(route.request().url()).searchParams.get("path");
    reads.push([route.request().method(), path]);
    const picture = VISUAL_PICTURES.workingTree[path];
    if (!picture) return route.fulfill({ status: 404 });
    return route.fulfill({
      headers: {
        "Content-Length": String(picture.bytes.length),
        "Last-Modified": "Fri, 14 Nov 2025 09:30:05 GMT",
      },
    });
  });
  const { taskReview, requests } = await openVisualReview(page, { file: "release-card.png" });
  const viewer = taskReview.locator("caffold-review-file-viewer");
  const popover = viewer.locator(".file-details-popover");
  const badge = viewer.locator('figure[data-side="after"] figcaption');
  const open = (path) => taskReview.locator(`button[data-file-tree-path="src/${path}"]`).click();
  const check = async (name, status) => {
    await viewer.locator(".file-details-button").click();
    await expect(popover.locator(".file-details-kind")).toHaveText(status);
    const size = VISUAL_PICTURES.workingTree[`src/${name}`].bytes.length;
    await expect(popover.locator("dd")).toHaveText(["PNG image", `${size} B`, /2025/, "vs HEAD"]);
    await expect(popover.locator("a[download]")).toHaveAttribute("download", name);
    await page.keyboard.press("Escape");
  };

  await expectDrawn(viewer.locator('figure[data-side="after"] img'));
  expect(reads).toEqual([]);
  await check("release-card.png", "Modified");
  expect(requests.images).toEqual(["src/release-card.png"]);
  await open("beta-badge.png");
  await expect(badge).toContainText("After 48 × 20");
  await check("beta-badge.png", "Added");
  await viewer.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(viewer.locator("figure")).toHaveCount(0);
  await check("beta-badge.png", "Added");

  await viewer.getByRole("button", { name: "Visual", exact: true }).click();
  await expect(badge).toContainText("After 48 × 20");
  await open("spring-banner.png");
  await expect(viewer.locator('figure[data-side="before"] figcaption')).toContainText("Before 80 × 20");
  await viewer.locator(".file-details-button").click();
  await expect(popover.locator("dd")).toHaveText(["vs HEAD"]);
  await expect(popover.locator("a[download]")).toHaveCount(0);
  expect(reads).toEqual([
    ["HEAD", "src/release-card.png"], ["HEAD", "src/beta-badge.png"], ["HEAD", "src/beta-badge.png"],
  ]);
});

test("compares an image's change side by side and paints what changed in Difference", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  const { taskReview } = await openVisualReview(page, { file: "release-card.png" });
  const axis = taskReview.locator('caffold-review-file-viewer .viewer-change-control');
  const visual = taskReview.locator("caffold-review-file-viewer caffold-visual-diff");
  const before = visual.locator('figure[data-side="before"]');
  const after = visual.locator('figure[data-side="after"]');

  await expect(axis.getByRole("button")).toHaveText(["Visual", "Preview"]);
  await expect(axis.getByRole("button", { name: "Visual" })).toHaveAttribute("aria-pressed", "true");
  // The way to compare stands under the representation choice above it, in a
  // row as tall as the header, with buttons as tall as the axis's.
  const modes = visual.locator("caffold-segmented-control");
  await expect(modes).toBeVisible();
  // What the Lucide stub draws for Images, Eye, Columns2, and Blend; the way to
  // compare keeps its labels on every screen.
  await expect(axis.locator('button[data-segmented-value="visual"] svg rect[x="8"][y="2"]')).toHaveCount(1);
  await expect(axis.locator('button[data-segmented-value="preview"] svg circle[r="3"]')).toHaveCount(1);
  await expect(modes.locator('button[data-segmented-value="side"] svg path[d="M12 3v18"]')).toHaveCount(1);
  await expect(modes.locator('button[data-segmented-value="difference"] svg circle[cx="15"]')).toHaveCount(1);
  expect(
    await modes
      .locator(".segmented-choice-label")
      .evaluateAll((labels) => labels.map((label) => getComputedStyle(label).display !== "none")),
  ).toEqual([true, true]);

  const [axisBox, modesBox] = [await axis.boundingBox(), await modes.boundingBox()];
  if (testInfo.project.name === "phone") {
    // A phone starts the heading's second row with the representation
    // choice; the way to compare starts under it.
    expect(Math.abs(modesBox.x - axisBox.x)).toBeLessThan(1);
  } else {
    // Elsewhere it ends on the header's end line, where the last button's
    // drawn square ends.
    const lastSquareRight = await taskReview
      .locator("caffold-review-file-viewer caffold-file-details")
      .evaluate((details) => {
        const button = details.shadowRoot.querySelector(".file-details-button");
        return button.getBoundingClientRect().right -
          Number.parseFloat(getComputedStyle(button, "::before").right);
      });
    expect(Math.abs(modesBox.x + modesBox.width - lastSquareRight)).toBeLessThan(1);
  }
  const header = taskReview.locator("caffold-review-file-viewer .viewer-panel > header");
  const [headerBox, barBox] = [await header.boundingBox(), await visual.locator(".visual-bar").boundingBox()];
  // A phone's heading stacks two rows over its border; the bar is one.
  const headerRow = testInfo.project.name === "phone" ? (headerBox.height - 1) / 2 : headerBox.height;
  expect(Math.abs(barBox.height - headerRow)).toBeLessThan(0.5);
  const buttonHeight = (control) =>
    control.locator("button > span").first().evaluate((span) => span.getBoundingClientRect().height);
  expect(Math.abs((await buttonHeight(modes)) - (await buttonHeight(axis)))).toBeLessThan(0.5);

  await expect(before.locator("figcaption")).toHaveText(
    `Before 64 × 40 · ${VISUAL_PICTURES.blobs[CARD_BLOB].bytes.length} B`,
  );
  await expect(after.locator("figcaption")).toHaveText(
    `After 64 × 40 · ${VISUAL_PICTURES.workingTree["src/release-card.png"].bytes.length} B`,
  );
  await expectDrawn(before.locator("img"));
  await expectDrawn(after.locator("img"));

  const [beforeBox, afterBox] = [await before.boundingBox(), await after.boundingBox()];
  if (testInfo.project.name === "phone") {
    expect(afterBox.y, "the sides stack on a phone").toBeGreaterThanOrEqual(beforeBox.y + beforeBox.height);
  } else {
    expect(afterBox.x, "the sides sit side by side").toBeGreaterThanOrEqual(beforeBox.x + beforeBox.width);
    expect(Math.abs(afterBox.y - beforeBox.y)).toBeLessThan(1);
  }
  // Pictures smaller than the stage keep their own size.
  await expect.poll(() => before.locator("img").evaluate((image) => image.getBoundingClientRect().width)).toBe(64);

  await visual.getByRole("button", { name: "Difference" }).click();
  await expect(visual.locator(".difference-captions")).toContainText("50.0% of pixels changed");
  await expectDrawn(visual.locator('img[alt="Changed pixels"]'));
  // The right half changed: its pixels are painted, the left half is faint.
  const painted = await visual.locator('img[alt="Changed pixels"]').evaluate((image) => {
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return [
      [...context.getImageData(48, 20, 1, 1).data],
      [...context.getImageData(8, 20, 1, 1).data],
    ];
  });
  expect(painted[0]).toEqual([229, 46, 63, 255]);
  expect(painted[1][3]).toBeLessThan(80);
});

test("keeps the way to compare across files and says what Difference cannot draw", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { taskReview, requests } = await openVisualReview(page, { file: "release-card.png" });
  const changes = taskReview.locator("caffold-git-diff-changes-tree");
  const axis = taskReview.locator('caffold-review-file-viewer .viewer-change-control');
  const visual = taskReview.locator("caffold-review-file-viewer caffold-visual-diff");
  const open = (path) => changes.locator(`button[data-file-tree-path="src/${path}"]`).click();

  await visual.getByRole("button", { name: "Difference" }).click();
  await expect(visual.locator(".difference-captions")).toContainText("50.0% of pixels changed");

  await open("app-icon.png");
  await expect(visual.getByRole("button", { name: "Difference" })).toHaveAttribute("aria-pressed", "true");
  await expect(visual.locator(".difference-message")).toHaveText(
    "Difference compares pictures of the same size. " +
      "Before is 32 × 32 and After is 64 × 64. Side by side shows both.",
  );
  await visual.getByRole("button", { name: "Side by side" }).click();
  // Both sides share one scale, so the picture that doubled draws twice as wide.
  await expectDrawn(visual.locator('figure[data-side="after"] img'));
  const widths = await visual.locator("figure img").evaluateAll((images) =>
    images.map((image) => image.getBoundingClientRect().width),
  );
  expect(widths).toEqual([32, 64]);

  await open("beta-badge.png");
  await expect(visual.locator("figure")).toHaveCount(1);
  await expect(visual.locator("figure figcaption")).toContainText("After 48 × 20");
  await expect(visual.locator("caffold-segmented-control")).toHaveCount(0);

  await open("spring-banner.png");
  await expect(visual.locator("figure figcaption")).toContainText("Before 80 × 20");

  await open("planner.rs");
  await expect(axis.getByRole("button", { name: "Diff" })).toHaveAttribute("aria-pressed", "true");
  // Diff is the address's default, so the address names no view.
  await expect(page).not.toHaveURL(/view=/);

  await open("logo.svg");
  await expect(axis.getByRole("button")).toHaveText(["Diff", "Visual", "Source", "Preview"]);
  await expect(axis.getByRole("button", { name: "Diff" })).toHaveAttribute("aria-pressed", "true");
  await axis.getByRole("button", { name: "Visual" }).click();
  await expect(page).toHaveURL(/view=visual/);
  // The way to compare outlived the files shown as Diff in between.
  await expect(visual.getByRole("button", { name: "Side by side" })).toHaveAttribute("aria-pressed", "true");
  await expectDrawn(visual.locator('figure[data-side="before"] img'));
  await expectDrawn(visual.locator('figure[data-side="after"] img'));
  expect(requests.versions).toContain("src/logo.svg");

  // The address keeps Visual for a file that also has Diff.
  await page.reload();
  await expect(axis.getByRole("button", { name: "Visual" })).toHaveAttribute("aria-pressed", "true");
  await expectDrawn(visual.locator('figure[data-side="after"] img'));
});

test("shows the side it got when the other cannot be fetched", { tag: "@server-steady" }, async ({ page }) => {
  const { taskReview } = await openVisualReview(page, {
    file: "release-card.png",
    failingBlobs: [CARD_BLOB],
  });
  const visual = taskReview.locator("caffold-review-file-viewer caffold-visual-diff");

  await expect(visual.locator('figure[data-side="before"]')).toContainText(
    "This picture could not be loaded.",
  );
  await expectDrawn(visual.locator('figure[data-side="after"] img'));
  await expect(taskReview.locator("caffold-review-file-viewer .error-panel")).toHaveCount(0);

  await visual.getByRole("button", { name: "Difference" }).click();
  await expect(visual.locator(".difference-message")).toHaveText(
    "Difference needs both pictures. Before could not be loaded.",
  );
});

test("asks again for the working tree side when the file changes, and never for a blob", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { taskReview, requests, changeWorkingTree } = await openVisualReview(page, {
    file: "release-card.png",
  });
  const after = taskReview.locator('caffold-visual-diff figure[data-side="after"]');
  await expectDrawn(after.locator("img"));
  const drawnBefore = await after.locator("img").getAttribute("src");
  expect(requests.blobs).toEqual([CARD_BLOB]);

  changeWorkingTree("src/release-card.png", pngBytes(64, 40, () => [0, 0, 0, 255]));
  // A tracked file that changes on disk may change Git status too, as the
  // server's watch reports it.
  await page.evaluate(() => {
    window.__caffoldMockEventSources.filter(
      (candidate) => candidate.channel === "watch" && candidate.context === "src" && candidate.readyState === 1,
    ).at(-1).emit("change", {
      revision: 2,
      paths: ["src/release-card.png"],
      gitStatusChanged: true,
      gitRefsChanged: false,
      overflow: false,
    });
  });

  await expect.poll(() => after.locator("img").getAttribute("src")).not.toBe(drawnBefore);
  await expectDrawn(after.locator("img"));
  expect(requests.blobs, "the blob is kept by its id").toEqual([CARD_BLOB]);
  expect(requests.images.length).toBeGreaterThanOrEqual(2);
});

test("chooses Difference through its Action Hint", { tag: "@server-steady" }, async ({ page }) => {
  const { taskReview } = await openVisualReview(page, { file: "release-card.png" });
  const visual = taskReview.locator("caffold-review-file-viewer caffold-visual-diff");
  await expectDrawn(visual.locator('figure[data-side="after"] img'));

  await activateActionHint(page, "Show Difference");

  await expect(visual.getByRole("button", { name: "Difference" })).toHaveAttribute("aria-pressed", "true");
  await expect(visual.locator(".difference-captions")).toContainText("50.0% of pixels changed");
});

async function expectDrawn(image) {
  await expect(image).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => image.evaluate((element) => element.complete && element.naturalWidth)).toBeGreaterThan(0);
}

test("returns stacked pictures to the one it was reading once they are drawn again", { tag: "@server-steady" }, async ({
  page,
}) => {
  // Two tall pictures stack on a stage this narrow, and the stage scrolls.
  const picture = [...pngBytes(200, 1200, () => [37, 99, 235, 255])];
  await page.goto("/settings/files");
  await importPageModule(page, "/assets/components/file-viewer/components/visual-diff.js");
  await page.evaluate((bytes) => {
    const visual = document.createElement("caffold-visual-diff");
    visual.id = "stacked-visual";
    visual.style.cssText = "position: fixed; top: 80px; left: 1rem; width: 360px; height: 480px;";
    document.body.append(visual);
    // Each showing fetches the sides again, as the file viewer does.
    window.stackedSides = () => {
      const side = () => {
        const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" });
        return { status: "fetched", url: URL.createObjectURL(blob), bytes: blob.size };
      };
      return { before: side(), after: side() };
    };
    visual.setComparison({ sides: window.stackedSides(), mode: "side" });
  }, picture);
  const visual = page.locator("#stacked-visual");
  const stage = visual.locator(".visual-stage");
  await expect(visual.locator('figure[data-side="after"] img')).toBeVisible();

  // The picture the stage's top edge falls on, and how far into it, in
  // hundredths of its height.
  const readingPlace = () => stage.evaluate((element) => {
    const figures = [...element.querySelectorAll("figure")];
    const top = element.getBoundingClientRect().top;
    const index = figures.findIndex((figure) => figure.getBoundingClientRect().bottom > top);
    const box = figures[index]?.getBoundingClientRect();
    return box
      ? { picture: index, fraction: Math.round(((top - box.top) / box.height) * 100) / 100 }
      : null;
  });
  await stage.evaluate(async (element) => {
    // The leaf records its position in the scroll event, after scrollTop
    // changes. Wait for that event before asking it for the saved position.
    const scrolled = new Promise(resolve => element.addEventListener("scroll", resolve, { once: true }));
    const box = element.querySelector('figure[data-side="after"]').getBoundingClientRect();
    element.scrollTop += box.top - element.getBoundingClientRect().top + 0.3 * box.height;
    await scrolled;
  });
  await expect.poll(readingPlace).toEqual({ picture: 1, fraction: 0.3 });

  // A Review back on screen hands the place over with the change, and the
  // sides arrive after it.
  await visual.evaluate((element) => {
    element.setComparison({
      sides: { before: { status: "loading" }, after: { status: "loading" } },
      mode: "side",
      position: element.readingPosition(),
    });
  });
  await expect(visual.getByText("Loading images...")).toBeVisible();
  expect(await stage.evaluate((element) => element.scrollTop)).toBe(0);
  await visual.evaluate((element) => {
    element.setComparison({ sides: window.stackedSides(), mode: "side" });
  });

  await expect(visual.locator('figure[data-side="after"] img')).toBeVisible();
  await expect.poll(readingPlace).toEqual({ picture: 1, fraction: 0.3 });
});

test("ends an image's comparison with the files around it", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { taskReview } = await openVisualReview(page, { file: "release-card.png" });
  const visual = taskReview.locator("caffold-review-file-viewer caffold-visual-diff");
  const cards = taskReview.locator(".viewer-adjacent-files");
  await expect(visual.locator("figure").first()).toBeVisible();
  await expect(cards).toBeVisible();
  // The cards sit under the pictures, above the room left for the
  // conversation's button, which their band keeps under them down to the
  // viewer's bottom.
  const [cardsBox, cardBox, visualBox, room] = await Promise.all([
    cards.boundingBox(),
    cards.locator(".viewer-adjacent-file").first().boundingBox(),
    visual.boundingBox(),
    floatingConversationRoom(taskReview),
  ]);
  const visualBottom = visualBox.y + visualBox.height;
  expect(Math.abs(cardsBox.y + cardsBox.height - visualBottom)).toBeLessThanOrEqual(1);
  expect(cardBox.y + cardBox.height + room).toBeLessThan(visualBottom);
});

test("leaves the room a floating control needs under the pictures only while nothing ends them", { tag: "@server-steady" }, async ({
  page,
}) => {
  const picture = [...pngBytes(40, 40, () => [37, 99, 235, 255])];
  await page.goto("/settings/files");
  const result = await page.evaluate(async (bytes) => {
    await import("/assets/components/file-viewer/components/visual-diff.js");
    const drawn = () => new Promise(requestAnimationFrame);
    const visual = document.createElement("caffold-visual-diff");
    visual.style.cssText =
      "position: fixed; top: 0; left: 0; width: 360px; height: 480px;" +
      " --file-viewer-scroll-end-clearance: 72px;";
    document.body.append(visual);
    const side = () => {
      const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" });
      return { status: "fetched", url: URL.createObjectURL(blob), bytes: blob.size };
    };
    visual.setComparison({ sides: { before: side(), after: side() }, mode: "side" });

    // How far above the viewer's bottom the pictures' stage ends.
    const underStage = async () => {
      await drawn();
      await drawn();
      const stage = visual.shadowRoot.querySelector(".visual-stage").getBoundingClientRect();
      return Math.round(visual.getBoundingClientRect().bottom - stage.bottom);
    };
    const alone = await underStage();
    const cards = document.createElement("div");
    cards.slot = "end";
    cards.style.height = "40px";
    visual.append(cards);
    return { alone, withCards: await underStage() };
  }, picture);

  // What ends the pictures keeps that room itself.
  expect(result).toEqual({ alone: 72, withCards: 40 });
});
