import { expect, test } from "@playwright/test";
import { copyFile, readFile, rm, writeFile } from "node:fs/promises";

import { repositoryPath } from "../../repository-paths.mjs";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { captureReviewScreenshot } from "../support/task-fixtures.js";
import { openCompletedTaskForReview } from "../support/task-review-test.js";

// The document is US Letter, 612 by 792 points. At the size it prints, 96 CSS
// pixels to the inch, a page is 816 pixels wide, so a phone must scale it down
// while a wider viewer stops there.
const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const PRINTED_PAGE_WIDTH = (PAGE_WIDTH * 96) / 72;

const FIXTURE_DOCUMENT = repositoryPath(
  "frontend/tests/e2e/fixtures",
  "review-document.pdf",
);

// Every project reviews the same workspace at once. The document is copied in
// under a name unique to the running test, inside an existing directory the
// file tree keeps collapsed, so a concurrent test keeps both its own file and
// the tree rows it already had.
const DOCUMENT_DIRECTORY = "planner";

function documentName(testInfo, suffix = "") {
  return `review-document${suffix}-${testInfo.testId}-${testInfo.repeatEachIndex}.pdf`;
}

function documentRoute(testInfo, suffix = "") {
  return `${DOCUMENT_DIRECTORY}/${documentName(testInfo, suffix)}`;
}

// The route encodes the separator inside the selected-file parameter.
function documentRouteParam(testInfo, suffix = "") {
  return encodeURIComponent(documentRoute(testInfo, suffix));
}

function documentPath(testInfo, suffix = "") {
  return repositoryPath(
    `frontend/tests/e2e/fixtures/home/src/${DOCUMENT_DIRECTORY}`,
    documentName(testInfo, suffix),
  );
}

test.beforeEach(async ({ page }, testInfo) => {
  await installBrowserDefaults(page);
  await copyFile(FIXTURE_DOCUMENT, documentPath(testInfo));
});

test.afterEach(async ({}, testInfo) => {
  await rm(documentPath(testInfo), { force: true });
});

function documentRequests(page, testInfo, suffix = "") {
  const pattern = new RegExp(
    `/api/document\\?path=${encodeURIComponent(`src/${documentRoute(testInfo, suffix)}`)
      .replace(".", "\\.")}`,
  );
  const requests = [];
  page.on("request", (request) => {
    if (pattern.test(request.url())) {
      requests.push(request.url());
    }
  });
  return { pattern, requests };
}

async function openDocument(page, testInfo, view = "preview", { beforeOpen } = {}) {
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await beforeOpen?.();
  await page.goto(
    `/tasks/${taskScenario.threadId}/review?nav=files&view=${view}` +
      `&file=${documentRouteParam(testInfo)}`,
  );
  return { taskScenario, taskReview };
}

// A response held back until the test lets it through.
function heldResponse() {
  let letThrough;
  const held = new Promise((resolve) => {
    letThrough = resolve;
  });
  return { held, letThrough };
}

// A document of blank US Letter pages, long enough to read well past its
// first page at any width.
function blankPages(count, comment = "") {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, index) => `${index + 3} 0 R`).join(" ")}] /Count ${count} >>`,
    ...Array.from({ length: count }, () =>
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] >>`),
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(body + comment, "latin1");
}

// The page the viewer's top edge falls on, from 0, and how far into it, as a
// share of its height in hundredths.
function readingPlace(viewer) {
  return viewer.evaluate((element) => {
    const pages = [...element.shadowRoot.querySelectorAll(".pdf-viewer-page")];
    const top = element.getBoundingClientRect().top;
    const index = pages.findIndex((candidate) => candidate.getBoundingClientRect().bottom > top);
    const box = pages[index].getBoundingClientRect();
    return { page: index, fraction: Math.round(((top - box.top) / box.height) * 100) / 100 };
  });
}

function scrollToPlace(viewer, page, fraction) {
  return viewer.evaluate((element, [index, share]) => {
    const box = element.shadowRoot.querySelectorAll(".pdf-viewer-page")[index].getBoundingClientRect();
    element.scrollTop += box.top - element.getBoundingClientRect().top + share * box.height;
  }, [page, fraction]);
}

async function markDrawnPage(viewer) {
  const canvas = viewer.locator(".pdf-viewer-page canvas").first();
  await expect(canvas).toBeVisible();
  await canvas.evaluate((element) => {
    element.dataset.drawnBefore = "";
  });
  return viewer.locator(".pdf-viewer-page canvas[data-drawn-before]");
}

test("renders a PDF as the only representation its file supports", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { requests } = documentRequests(page, testInfo);

  // A PDF has no source text, so a Source route normalizes to Preview.
  const { taskScenario, taskReview } = await openDocument(page, testInfo, "source");
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.threadId}/review?nav=files&view=preview` +
      `&file=${documentRouteParam(testInfo)}`,
  );
  await expect(taskReview.getByRole("button", { name: "Source", exact: true }))
    .toBeHidden();
  await expect(taskReview.getByRole("button", { name: "Preview", exact: true }))
    .toHaveAttribute("aria-pressed", "true");

  const viewer = taskReview.locator("caffold-pdf-viewer");
  await expect(viewer).toHaveAttribute("data-render-state", "pdf");
  await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(2);

  const canvas = viewer.locator(".pdf-viewer-page canvas").first();
  await expect(canvas).toBeVisible();
  await expect.poll(() => canvas.evaluate((element) => {
    const { data } = element
      .getContext("2d")
      .getImageData(0, 0, element.width, element.height);
    let painted = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index] !== 0 || data[index + 1] !== 0 || data[index + 2] !== 0) {
        painted += 1;
      }
    }
    return painted;
  })).toBeGreaterThan(0);

  // The page keeps the document's aspect ratio, never overflows the panel it
  // scrolls inside, and never grows past the size it prints at.
  const pageBox = await viewer.locator(".pdf-viewer-page").first().boundingBox();
  expect(pageBox.width / pageBox.height).toBeCloseTo(PAGE_WIDTH / PAGE_HEIGHT, 2);
  expect(pageBox.width).toBeLessThanOrEqual(PRINTED_PAGE_WIDTH);
  const overflow = await viewer.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  const available = await viewer.evaluate((element) => {
    const style = window.getComputedStyle(element);
    return element.clientWidth -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight);
  });
  if (available < PRINTED_PAGE_WIDTH) {
    // A narrower panel scales the page down to the space it has.
    expect(pageBox.width).toBeCloseTo(available, 0);
  } else {
    expect(pageBox.width).toBeCloseTo(PRINTED_PAGE_WIDTH, 0);
  }

  await captureReviewScreenshot(page, testInfo, "tasks-pdf-preview");
});

test("reads the document again after the file changes", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const { pattern, requests } = documentRequests(page, testInfo);

  const { taskReview } = await openDocument(page, testInfo);
  const viewer = taskReview.locator("caffold-pdf-viewer");
  await expect(viewer).toHaveAttribute("data-render-state", "pdf");
  // The viewer does not wait for the navigator, and the refresh below reports a
  // change only to a file the navigator has listed and selected.
  await expect(
    taskReview
      .locator("caffold-file-navigator")
      .locator(`button[data-file-tree-path="src/${documentRoute(testInfo)}"]`),
  ).toHaveAttribute("aria-current", "true");
  expect(requests).toHaveLength(1);

  const original = await readFile(FIXTURE_DOCUMENT);
  // A trailing comment changes the file's bytes and modification time without
  // changing what it renders.
  await writeFile(
    documentPath(testInfo),
    Buffer.concat([original, Buffer.from("\n% replaced\n")]),
  );
  const reread = page.waitForRequest(pattern);
  // A refresh of the selected file asks the server again, which answers with
  // the changed file's new version.
  await taskReview
    .locator("caffold-file-navigator")
    .evaluate((navigator) => navigator.requestRefresh({ selected: true }));
  await reread;

  await expect(viewer).toHaveAttribute("data-render-state", "pdf");
  await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(2);
  expect(requests).toHaveLength(2);
});

test("reads a document once when the file list arrives after it", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const { pattern, requests } = documentRequests(page, testInfo);
  const listing = heldResponse();
  const status = heldResponse();
  const listingPattern = new RegExp(`/api/list\\?path=src%2F${DOCUMENT_DIRECTORY}(?:&|$)`);
  const statusPattern = /\/api\/git\/status(?:\?|$)/;
  const firstRead = page.waitForRequest(pattern);

  const { taskReview } = await openDocument(page, testInfo, "preview", {
    beforeOpen: async () => {
      await page.route(listingPattern, async (route) => {
        await listing.held;
        await route.continue();
      });
      await page.route(statusPattern, async (route) => {
        await status.held;
        await route.continue();
      });
    },
  });
  await firstRead;

  // The viewer read the file before the list knew it; the list arrives next,
  // and then the status, whose arrival loads the viewer again.
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  await expect(fileViewer.locator("caffold-pdf-viewer")).toHaveAttribute("data-render-state", "pdf");
  await fileViewer.getByRole("button", { name: `Show details for ${documentName(testInfo)}` }).click();
  await expect(fileViewer.locator('[data-file-details-fact="size"] dd')).toHaveText("932 B");
  const listed = page.waitForResponse(listingPattern);
  listing.letThrough();
  await listed;
  await expect(
    taskReview
      .locator("caffold-file-navigator")
      .locator(`button[data-file-tree-path="src/${documentRoute(testInfo)}"]`),
  ).toHaveAttribute("aria-current", "true");
  await fileViewer.evaluate((element) => {
    const setDocument = element.setDocument;
    element.setDocument = function (...args) {
      this.dataset.shownAgain = "";
      return setDocument.apply(this, args);
    };
  });
  const statusArrived = page.waitForResponse(statusPattern);
  status.letThrough();
  await statusArrived;
  await expect(fileViewer).toHaveAttribute("data-shown-again", "");

  const viewer = taskReview.locator("caffold-pdf-viewer");
  await expect(viewer).toHaveAttribute("data-render-state", "pdf");
  expect(requests).toHaveLength(1);
});

test("keeps the drawn document when a check finds the file unchanged", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const { pattern, requests } = documentRequests(page, testInfo);
  const { taskReview } = await openDocument(page, testInfo);
  const viewer = taskReview.locator("caffold-pdf-viewer");
  await expect(viewer).toHaveAttribute("data-render-state", "pdf");
  const navigator = taskReview.locator("caffold-file-navigator");
  await expect(
    navigator.locator(`button[data-file-tree-path="src/${documentRoute(testInfo)}"]`),
  ).toHaveAttribute("aria-current", "true");
  const drawnBefore = await markDrawnPage(viewer);

  // The next check can start only after the unchanged answer is accepted.
  // Use that request to observe completion without reading the viewer's state.
  const unchangedAnswer = heldResponse();
  await page.route(pattern, async (route) => {
    await unchangedAnswer.held;
    await route.continue();
  }, { times: 1 });
  const checking = page.waitForRequest(pattern);
  await navigator.evaluate((element) => element.requestRefresh({ selected: true }));
  await checking;
  const nextCheck = page.waitForRequest(pattern);
  await navigator.evaluate((element) => element.requestRefresh({ selected: true }));
  unchangedAnswer.letThrough();
  await nextCheck;

  expect(requests).toHaveLength(3);
  await expect(drawnBefore).toHaveCount(1);
  await expect(viewer).toHaveAttribute("data-render-state", "pdf");
});

test("keeps the open document while the review switches representations", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { requests } = documentRequests(page, testInfo);

  const { taskReview } = await openDocument(page, testInfo);
  const viewer = taskReview.locator("caffold-pdf-viewer");
  await expect(viewer).toHaveAttribute("data-render-state", "pdf");
  expect(requests).toHaveLength(1);

  await taskReview.getByRole("button", { name: "Diff", exact: true }).click();
  await expect(viewer).toHaveCount(0);
  await taskReview.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(viewer).toHaveAttribute("data-render-state", "pdf");
  await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(2);

  // The panel is rebuilt, so the document is read again; the file itself is
  // unchanged, so its source URL is.
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
});

test("reads the newly selected document into the retained PDF panel", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const first = documentRequests(page, testInfo);
  const second = documentRequests(page, testInfo, "-second");
  await copyFile(FIXTURE_DOCUMENT, documentPath(testInfo, "-second"));
  try {
    const { taskScenario, taskReview } = await openDocument(page, testInfo);
    const viewer = taskReview.locator("caffold-pdf-viewer");
    await expect(viewer).toHaveAttribute("data-render-state", "pdf");

    await taskReview
      .locator("caffold-file-navigator")
      .locator(`button[data-file-tree-path="src/${documentRoute(testInfo, "-second")}"]`)
      .click();
    await expect(page).toHaveURL(
      `/tasks/${taskScenario.threadId}/review?nav=files&view=preview` +
        `&file=${documentRouteParam(testInfo, "-second")}`,
    );

    // The panel is reused across the selection, so the component itself has to
    // replace the document it holds.
    await expect(viewer).toHaveAttribute("data-render-state", "pdf");
    await expect(viewer.locator(".pdf-viewer-page canvas").first()).toBeVisible();
    expect(first.requests).toHaveLength(1);
    expect(second.requests).toHaveLength(1);
  } finally {
    await rm(documentPath(testInfo, "-second"), { force: true });
  }
});

test("reports an unavailable PDF without replacing the review surface", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { pattern } = documentRequests(page, testInfo);
  await page.route(pattern, (route) =>
    route.fulfill({
      status: 413,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "file_too_large", message: "file is too large" },
      }),
    }));

  const { taskReview } = await openDocument(page, testInfo);
  const viewer = taskReview.locator("caffold-pdf-viewer");

  await expect(viewer).toHaveAttribute("data-render-state", "error");
  await expect(viewer).toContainText("This PDF could not be displayed.");
  await expect(taskReview.getByRole("button", { name: "Preview", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect(taskReview.locator("caffold-file-navigator")).toBeVisible();
});

test("returns to the page it was reading after another surface, at the same width or another", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await writeFile(documentPath(testInfo), blankPages(6));
  const { taskReview } = await openDocument(page, testInfo);
  const tasksPage = page.locator("caffold-tasks-page");
  const viewer = taskReview.locator("caffold-pdf-viewer");
  await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(6);
  await scrollToPlace(viewer, 3, 0.4);
  await expect.poll(() => readingPlace(viewer)).toEqual({ page: 3, fraction: 0.4 });
  const wideTop = await viewer.evaluate((element) => element.scrollTop);

  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(viewer).toBeHidden();
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(6);
  await expect.poll(() => readingPlace(viewer)).toEqual({ page: 3, fraction: 0.4 });

  // A page narrower than its own width is shorter, so the same pixels would
  // reach another page.
  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await page.setViewportSize({ width: 560, height: 800 });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(6);
  await expect.poll(() => readingPlace(viewer)).toEqual({ page: 3, fraction: 0.4 });
  expect(await viewer.evaluate((element) => element.scrollTop)).toBeLessThan(wideTop - 100);
});

test("stays on the page it was reading when the document changes", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await writeFile(documentPath(testInfo), blankPages(6));
  const { pattern } = documentRequests(page, testInfo);
  const { taskReview } = await openDocument(page, testInfo);
  const viewer = taskReview.locator("caffold-pdf-viewer");
  const navigator = taskReview.locator("caffold-file-navigator");
  // The refresh below reports a change only to a file the navigator has
  // listed and selected.
  await expect(
    navigator.locator(`button[data-file-tree-path="src/${documentRoute(testInfo)}"]`),
  ).toHaveAttribute("aria-current", "true");
  await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(6);
  await scrollToPlace(viewer, 3, 0.4);
  await expect.poll(() => readingPlace(viewer)).toEqual({ page: 3, fraction: 0.4 });
  const drawnBefore = await markDrawnPage(viewer);

  // A trailing comment changes the file without changing what it draws.
  await writeFile(documentPath(testInfo), blankPages(6, "% replaced\n"));
  const reread = page.waitForResponse(pattern);
  await navigator.evaluate((element) => element.requestRefresh({ selected: true }));
  await reread;

  await expect(drawnBefore).toHaveCount(0);
  await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(6);
  await expect.poll(() => readingPlace(viewer)).toEqual({ page: 3, fraction: 0.4 });
});

test("returns to the page it was reading in a document opened again after another", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await writeFile(documentPath(testInfo), blankPages(6));
  await writeFile(documentPath(testInfo, "-second"), blankPages(2));
  try {
    const { taskReview } = await openDocument(page, testInfo);
    const viewer = taskReview.locator("caffold-pdf-viewer");
    const navigator = taskReview.locator("caffold-file-navigator");
    await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(6);
    await scrollToPlace(viewer, 3, 0.4);
    await expect.poll(() => readingPlace(viewer)).toEqual({ page: 3, fraction: 0.4 });

    await navigator
      .locator(`button[data-file-tree-path="src/${documentRoute(testInfo, "-second")}"]`)
      .click();
    await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(2);
    await expect.poll(() => readingPlace(viewer)).toEqual({ page: 0, fraction: expect.any(Number) });
    expect(await viewer.evaluate((element) => element.scrollTop)).toBe(0);

    await navigator
      .locator(`button[data-file-tree-path="src/${documentRoute(testInfo)}"]`)
      .click();
    await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(6);
    await expect.poll(() => readingPlace(viewer)).toEqual({ page: 3, fraction: 0.4 });
  } finally {
    await rm(documentPath(testInfo, "-second"), { force: true });
  }
});

// The room the viewer gives its pages, and the box and drawn canvas of each
// page.
function pdfLayout(viewer) {
  return viewer.evaluate((element) => {
    const style = getComputedStyle(element);
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    return {
      room: {
        width: element.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight),
        height: element.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom),
      },
      pages: [...element.shadowRoot.querySelectorAll(".pdf-viewer-page")].map((page) => {
        const box = page.getBoundingClientRect();
        const canvas = page.querySelector("canvas");
        return {
          width: box.width,
          height: box.height,
          canvasWidth: canvas?.width ?? 0,
          canvasHeight: canvas?.height ?? 0,
          sharpWidth: Math.round(page.clientWidth * ratio),
        };
      }),
    };
  });
}

async function openZoom(taskReview) {
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  await fileViewer.getByRole("button", { name: "Zoom", exact: true }).click();
  const zoom = fileViewer.locator("caffold-zoom-control");
  await expect(zoom).toBeVisible();
  return {
    zoom,
    percent: zoom.getByRole("textbox", { name: "Zoom percent" }),
    slider: zoom.getByRole("slider", { name: "Zoom" }),
  };
}

test("Zoom fits a page to the viewer or draws it at a percent of the size it prints at, on the page it was reading", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await writeFile(documentPath(testInfo), blankPages(6));
  const { taskReview } = await openDocument(page, testInfo);
  const viewer = taskReview.locator("caffold-pdf-viewer");
  await expect(viewer.locator(".pdf-viewer-page")).toHaveCount(6);
  const { zoom, percent, slider } = await openZoom(taskReview);

  // Fit page keeps a whole page within the viewer's height.
  await zoom.getByRole("button", { name: "Fit page" }).click();
  await expect.poll(async () => {
    const { room, pages } = await pdfLayout(viewer);
    return pages[0].height <= room.height + 1;
  }).toBe(true);
  const whole = (await pdfLayout(viewer)).pages[0];
  expect(whole.width / whole.height).toBeCloseTo(PAGE_WIDTH / PAGE_HEIGHT, 2);
  await expect(percent).toHaveValue(`${Math.round((whole.width / PRINTED_PAGE_WIDTH) * 100)}%`);

  // A percent is that share of the size the page prints at, and the place
  // read stays on screen.
  await scrollToPlace(viewer, 3, 0.4);
  await expect.poll(() => readingPlace(viewer)).toEqual({ page: 3, fraction: 0.4 });
  await percent.fill("150");
  await percent.press("Enter");
  await expect.poll(async () => (await pdfLayout(viewer)).pages[3].width).toBeCloseTo(PRINTED_PAGE_WIDTH * 1.5, 0);
  const kept = await readingPlace(viewer);
  expect(kept.page).toBe(3);
  expect(Math.abs(kept.fraction - 0.4)).toBeLessThanOrEqual(0.02);
  await expect.poll(async () => {
    const { pages } = await pdfLayout(viewer);
    return pages[3].canvasWidth === pages[3].sharpWidth;
  }).toBe(true);

  // While the slider is held, the page keeps the picture it has, stretched to
  // its box; let go of, the page is drawn at its new size.
  const drawnAt = (await pdfLayout(viewer)).pages[3].canvasWidth;
  const box = await slider.boundingBox();
  const middle = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.65, middle);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, middle, { steps: 5 });
  await expect.poll(async () => (await pdfLayout(viewer)).pages[3].width)
    .toBeGreaterThan(PRINTED_PAGE_WIDTH * 1.5 + 50);
  expect((await pdfLayout(viewer)).pages[3].canvasWidth).toBe(drawnAt);
  await page.mouse.up();
  await expect.poll(async () => {
    const { pages } = await pdfLayout(viewer);
    return pages[3].canvasWidth === pages[3].sharpWidth && pages[3].canvasWidth !== drawnAt;
  }).toBe(true);
});

test.describe("on a screen of two device pixels to the CSS pixel", () => {
  test.use({ deviceScaleFactor: 2 });

  test("draws a page zoomed far in coarser, within the canvas size an iPhone draws", { tag: "@server-steady" }, async ({
    page,
  }, testInfo) => {
    await writeFile(documentPath(testInfo), blankPages(2));
    const { taskReview } = await openDocument(page, testInfo);
    const viewer = taskReview.locator("caffold-pdf-viewer");
    await expect(viewer.locator(".pdf-viewer-page canvas").first()).toBeVisible();
    const { percent } = await openZoom(taskReview);

    await percent.fill("400");
    await percent.press("Enter");
    await expect.poll(async () => (await pdfLayout(viewer)).pages[0].canvasWidth)
      .toBeGreaterThan(PRINTED_PAGE_WIDTH * 4);
    const [first] = (await pdfLayout(viewer)).pages;
    expect(first.canvasWidth * first.canvasHeight).toBeLessThanOrEqual(4096 * 4096);
    expect(first.canvasWidth).toBeLessThan(first.sharpWidth);
    expect(first.canvasWidth / first.canvasHeight).toBeCloseTo(PAGE_WIDTH / PAGE_HEIGHT, 2);
  });
});
