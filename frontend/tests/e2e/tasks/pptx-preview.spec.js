import { expect, test } from "@playwright/test";
import { rm, writeFile } from "node:fs/promises";

import { repositoryPath } from "../../repository-paths.mjs";
import {
  activateActionHint,
  waitForActionHintTarget,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { importPageModule } from "../support/page-modules.js";
import { presentationDeck } from "../support/presentation-fixture.js";
import { captureReviewScreenshot } from "../support/task-fixtures.js";
import { openCompletedTaskForReview } from "../support/task-review-test.js";

// pptxgenjs's default 16:9 slide, 10 by 5.625 inches, in CSS pixels.
const SLIDE_WIDTH = 960;

const PICTURE =
  "image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

// Three slides: the first links out of the deck, to the third slide, and to a
// script URL that would mark the window if it ever ran, from its text and from
// two whole pictures; the second holds a video with its poster and an audio
// clip with the picture PowerPoint gives it.
function reviewDeck(presentation) {
  const opening = presentation.addSlide();
  opening.addText("Quarterly deck", { x: 0.5, y: 0.4, w: 6, h: 0.6, fontSize: 28 });
  opening.addText([
    { text: "Quarterly report", options: { hyperlink: { url: "https://example.com/report" } } },
  ], { x: 0.5, y: 1.4, w: 6, h: 0.5 });
  opening.addText([
    { text: "Appendix", options: { hyperlink: { slide: 3 } } },
  ], { x: 0.5, y: 2.1, w: 6, h: 0.5 });
  opening.addText([
    {
      text: "Unsafe link",
      options: { hyperlink: { url: "javascript:window.__pptxLinkRan = true" } },
    },
  ], { x: 0.5, y: 2.8, w: 6, h: 0.5 });
  opening.addText([
    { text: "Author's caption", options: { hyperlink: { slide: 2, tooltip: "Go to slide 3" } } },
  ], { x: 0.5, y: 3.5, w: 6, h: 0.5 });
  opening.addImage({ data: PICTURE, x: 7, y: 1.4, w: 2, h: 1.2, hyperlink: { slide: 3 } });
  opening.addImage({
    data: PICTURE,
    x: 7,
    y: 3,
    w: 2,
    h: 1.2,
    hyperlink: { url: "https://example.com/diagram" },
  });

  const media = presentation.addSlide();
  media.addText("Recorded demo", { x: 0.5, y: 0.4, w: 6, h: 0.6 });
  media.addMedia({
    type: "video",
    data: "video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDE=",
    cover: PICTURE,
    x: 0.5,
    y: 1.2,
    w: 4,
    h: 2.25,
  });
  media.addMedia({
    type: "audio",
    data: "audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4LjI5LjEwMAAAAAAAAAAAAAAA",
    x: 5.5,
    y: 1.2,
    w: 1,
    h: 1,
  });

  presentation.addSlide().addText("Appendix notes", { x: 0.5, y: 0.4, w: 6, h: 0.6 });
}

// Every project reviews the same workspace at once, so each test writes its
// deck under a name unique to it, inside a directory the file tree keeps
// collapsed.
const DOCUMENT_DIRECTORY = "planner";

function documentName(testInfo) {
  return `review-deck-${testInfo.testId}-${testInfo.repeatEachIndex}.pptx`;
}

function documentRoute(testInfo) {
  return `${DOCUMENT_DIRECTORY}/${documentName(testInfo)}`;
}

function documentPath(testInfo) {
  return repositoryPath(
    `frontend/tests/e2e/fixtures/home/src/${DOCUMENT_DIRECTORY}`,
    documentName(testInfo),
  );
}

async function openDocument(page, testInfo, view = "preview", { beforeOpen } = {}) {
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await beforeOpen?.();
  await page.goto(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=${view}` +
      `&file=${encodeURIComponent(documentRoute(testInfo))}`,
  );
  return { taskScenario, taskReview };
}

test.beforeEach(async ({ page }, testInfo) => {
  await installBrowserDefaults(page);
  await writeFile(documentPath(testInfo), await presentationDeck(reviewDeck));
});

// Six slides of one line each, so the deck reads well past its first slide at
// any width.
function longDeck(label) {
  return (presentation) => {
    for (let index = 1; index <= 6; index += 1) {
      presentation.addSlide().addText(`${label} ${index}`, { x: 1, y: 1, w: 6, h: 1 });
    }
  };
}

// The slide the viewer's top edge falls on, from 0, and how far into it, as a
// share of its height in hundredths.
function readingPlace(viewer) {
  return viewer.evaluate((element) => {
    const slides = [...element.shadowRoot.querySelector(".pptx-viewer-document").shadowRoot
      .querySelectorAll(".pptx-viewer-slides > [data-slide-index]")];
    const top = element.getBoundingClientRect().top;
    const slide = slides.find((candidate) => candidate.getBoundingClientRect().bottom > top);
    const box = slide.getBoundingClientRect();
    return {
      slide: Number(slide.dataset.slideIndex),
      fraction: Math.round(((top - box.top) / box.height) * 100) / 100,
    };
  });
}

function scrollToPlace(viewer, slide, fraction) {
  return viewer.evaluate((element, [index, share]) => {
    const box = element.shadowRoot.querySelector(".pptx-viewer-document").shadowRoot
      .querySelector(`[data-slide-index="${index}"]`).getBoundingClientRect();
    element.scrollTop += box.top - element.getBoundingClientRect().top + share * box.height;
  }, [slide, fraction]);
}

test.afterEach(async ({}, testInfo) => {
  await rm(documentPath(testInfo), { force: true });
});

test("page spacing and frames survive lazy mounting and resizing", { tag: "@all-viewports" }, async ({ page }) => {
  const bytes = await presentationDeck((presentation) => {
    for (let index = 1; index <= 24; index += 1) {
      presentation.addSlide().addText(`Page ${index}`, { x: 1, y: 1, w: 6, h: 1 });
    }
  });
  await page.goto("/settings/files");
  await importPageModule(page, "/assets/components/pptx-viewer.js");
  await page.evaluate((data) => {
    const viewer = document.createElement("caffold-pptx-viewer");
    viewer.id = "page-chrome-viewer";
    viewer.style.cssText = "position: fixed; inset: 80px 1rem 1rem; max-width: calc(100vw - 2rem);";
    viewer.file = { file: new Blob([new Uint8Array(data)]), newerCopy: false };
    document.body.append(viewer);
  }, [...bytes]);

  const viewer = page.locator("#page-chrome-viewer");
  await expect(viewer).toHaveAttribute("data-render-state", "pptx");
  const slides = viewer.locator("[data-slide-index]");
  await expect(slides).toHaveCount(24);
  await expect(viewer.locator(".pptx-viewer-document")).toHaveCSS("padding", "0px");
  await expect(viewer.locator(".pptx-viewer-document")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

  const spacing = await page.evaluate(() => `${parseFloat(getComputedStyle(document.documentElement).fontSize)}px`);
  for (const width of [null, "320px", "900px"]) {
    await viewer.evaluate((element, value) => { element.style.width = value ?? ""; }, width);
    await expect.poll(() => viewer.evaluate((element) => {
      const container = element.shadowRoot.querySelector(".pptx-viewer-document").shadowRoot
        .querySelector(".pptx-viewer-slides");
      const frame = container.querySelector("[data-slide-index] > div");
      return Math.abs(frame.getBoundingClientRect().width - Math.min(960, container.clientWidth)) <= 1;
    })).toBe(true);
    await expect(slides.first()).toHaveCSS("margin-bottom", spacing);
    await expect(slides.nth(22)).toHaveCSS("margin-bottom", spacing);
    await expect(slides.last()).toHaveCSS("margin-bottom", "0px");
    // Chrome serializes the shadow's color first; its geometry distinguishes
    // the page frame from the renderer's offset, blurred shadow.
    await expect(slides.first().locator(":scope > div")).toHaveCSS("box-shadow", / 0px 0px 0px 1px$/);
    await viewer.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(slides.last()).toContainText("Page 24");
    await expect(slides.last().locator(":scope > div")).toHaveCSS("box-shadow", / 0px 0px 0px 1px$/);
  }

  expect(await viewer.evaluate(async (element) => {
    const child = element.shadowRoot.querySelector("caffold-pptx-document");
    const slide = child.shadowRoot.querySelector('[data-slide-index="23"] > div');
    const top = element.scrollTop;
    element.requestUpdate();
    await element.updateComplete;
    await child.updateComplete;
    return {
      child: element.shadowRoot.querySelector("caffold-pptx-document") === child,
      slide: child.shadowRoot.querySelector('[data-slide-index="23"] > div') === slide,
      scroll: element.scrollTop === top,
    };
  })).toEqual({ child: true, slide: true, scroll: true });
});

test("renders a PowerPoint deck as the only representation its file supports", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  // A deck has no source text, so a Source route normalizes to Preview.
  const { taskScenario, taskReview } = await openDocument(page, testInfo, "source");
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=preview` +
      `&file=${encodeURIComponent(documentRoute(testInfo))}`,
  );
  await expect(taskReview.getByRole("button", { name: "Source", exact: true }))
    .toBeHidden();
  await expect(taskReview.getByRole("button", { name: "Preview", exact: true }))
    .toHaveAttribute("aria-pressed", "true");

  const viewer = taskReview.locator("caffold-pptx-viewer");
  await expect(viewer).toHaveAttribute("data-render-state", "pptx");
  await expect(viewer.getByText("Quarterly deck")).toBeVisible();

  // The first slide fits the viewer's width, and never grows past its own.
  const available = await viewer.evaluate((element) => {
    const style = window.getComputedStyle(element);
    return element.clientWidth -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight);
  });
  const slide = viewer.locator('[data-slide-index="0"]');
  const width = await slide.evaluate((element) => element.getBoundingClientRect().width);
  expect(Math.abs(width - Math.min(SLIDE_WIDTH, available))).toBeLessThanOrEqual(1);
  const overflow = await viewer.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  // A panel wider than the slide leaves it at its own size.
  await viewer.evaluate((element) => {
    element.style.width = "1400px";
    element.style.maxWidth = "none";
  });
  await expect.poll(() => slide.evaluate((element) =>
    Math.round(element.getBoundingClientRect().width))).toBe(SLIDE_WIDTH);
  await viewer.evaluate((element) => {
    element.style.width = "";
    element.style.maxWidth = "";
  });
  await expect.poll(() => slide.evaluate((element) => element.getBoundingClientRect().width))
    .toBeCloseTo(Math.min(SLIDE_WIDTH, available), 0);

  // Both visible slides load pictures asynchronously after their text. Capture
  // the completed document rather than whichever images have arrived so far.
  await expect(slide.locator("img")).toHaveCount(2);
  await expect(viewer.locator('[data-slide-index="1"] img')).toHaveCount(2);
  await expect.poll(() => viewer.locator("img").evaluateAll((images) =>
    images.every((image) => image.complete && image.naturalWidth > 0)))
    .toBe(true);

  await captureReviewScreenshot(page, testInfo, "tasks-pptx-preview");
});

test("reaches the deck's links and jumps to a linked slide", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { taskReview } = await openDocument(page, testInfo);
  const viewer = taskReview.locator("caffold-pptx-viewer");
  await expect(viewer.getByText("Quarterly deck")).toBeVisible();

  // Only the web link becomes a link out of the deck.
  const report = viewer.getByRole("link", { name: "Quarterly report" });
  await expect(report).toHaveAttribute("href", "https://example.com/report");
  await expect(report).toHaveAttribute("target", "_blank");
  await expect(viewer.locator("a")).toHaveCount(1);
  await expect(viewer.getByText("Unsafe link")).toBeVisible();

  // Where the third slide sits inside the scrollport, whether or not the
  // renderer has drawn it yet.
  const appendixPlacement = () => viewer.evaluate((element) => {
    const slide = element.shadowRoot.querySelector(".pptx-viewer-document").shadowRoot
      .querySelector('[data-slide-index="2"]');
    const port = element.getBoundingClientRect();
    const box = slide.getBoundingClientRect();
    return {
      below: box.top >= port.bottom,
      inside: box.top >= port.top - 1 && box.bottom <= port.bottom + 1,
    };
  });
  expect((await appendixPlacement()).below).toBe(true);

  await waitForActionHintTarget(page, "Open Quarterly report in a new tab");
  await activateActionHint(page, "Go to Appendix (slide 3)");

  // The viewer scrolls until the linked slide is in view.
  await expect.poll(async () => (await appendixPlacement()).inside).toBe(true);
  await expect(viewer.getByText("Appendix notes")).toBeVisible();
  expect(await page.evaluate(() => window.__pptxLinkRan)).toBeUndefined();
});

test("reaches a link on a whole picture from the keyboard", { tag: ["@server-changes", "@webkit"] }, async ({
  page,
}, testInfo) => {
  let displayLocale = "en";
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale },
  }));
  const { taskScenario, taskReview } = await openDocument(page, testInfo);
  const viewer = taskReview.locator("caffold-pptx-viewer");
  await expect(viewer.getByText("Quarterly deck")).toBeVisible();

  // The renderer only makes the pictures clickable; the viewer gives them the
  // keyboard.
  const jump = viewer.getByRole("link", { name: "Go to slide 3", exact: true });
  const authored = viewer.getByRole("link", { name: "Author's caption", exact: true });
  const diagram = viewer.getByRole("link", { name: "https://example.com/diagram" });
  await expect(authored).toHaveAttribute("title", "Go to slide 3");
  await expect(jump).toHaveAttribute("tabindex", "0");
  await expect(diagram).toHaveAttribute("tabindex", "0");
  await waitForActionHintTarget(page, "Go to slide 3");
  await waitForActionHintTarget(page, "Open https://example.com/diagram");

  await jump.focus();
  displayLocale = "ko";
  await page.evaluate((taskId) => {
    const gateway = window.__caffoldTaskSse;
    gateway.nativeEmit(gateway.source(taskId).physical, "display-locale-changed", {});
  }, taskScenario.taskId);
  const koreanJump = viewer.getByRole("link", { name: "3번 슬라이드로 이동", exact: true });
  await expect(koreanJump).toHaveAttribute("title", "3번 슬라이드로 이동");
  await expect(koreanJump).toBeFocused();
  await expect(authored).toHaveAttribute("title", "Go to slide 3");
  await expect(diagram).toHaveAttribute("title", "https://example.com/diagram");

  await page.keyboard.press("Enter");
  await expect.poll(() => viewer.evaluate((element) => {
    const slide = element.shadowRoot.querySelector(".pptx-viewer-document").shadowRoot
      .querySelector('[data-slide-index="2"]');
    const port = element.getBoundingClientRect();
    const box = slide.getBoundingClientRect();
    return box.top >= port.top - 1 && box.bottom <= port.bottom + 1;
  })).toBe(true);
});

test("shows a deck's media as its pictures without playing it", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { taskReview } = await openDocument(page, testInfo);
  const viewer = taskReview.locator("caffold-pptx-viewer");
  await expect(viewer).toHaveAttribute("data-render-state", "pptx");

  const mediaSlide = viewer.locator('[data-slide-index="1"]');
  await mediaSlide.scrollIntoViewIfNeeded();
  await expect(mediaSlide.getByText("Recorded demo")).toBeVisible();

  // The video's poster stands in for it, and the audio clip leaves only its
  // picture.
  await expect(mediaSlide.locator("img.pptx-viewer-media-poster")).toHaveCount(1);
  await expect(mediaSlide.locator("img.pptx-viewer-media-poster")).toBeVisible();
  await expect(mediaSlide.locator("img.pptx-viewer-media-poster")).toHaveCSS("object-fit", "contain");
  await expect(mediaSlide.locator("img")).toHaveCount(2);
  await expect(viewer.locator("video, audio")).toHaveCount(0);
  await expect(viewer.getByText("Media is not played in this preview.")).toHaveCount(0);
});

test("reports an unavailable deck without replacing the review surface", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await page.route(/\/api\/document\?path=/, (route) =>
    route.fulfill({
      status: 413,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "file_too_large", message: "file is too large" },
      }),
    }));

  const { taskReview } = await openDocument(page, testInfo);
  const viewer = taskReview.locator("caffold-pptx-viewer");

  await expect(viewer).toHaveAttribute("data-render-state", "error");
  await expect(viewer).toContainText("This document could not be displayed.");
  await expect(taskReview.getByRole("button", { name: "Preview", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect(taskReview.locator("caffold-file-navigator")).toBeVisible();
});

test("returns to the slide it was reading after another surface, at the same width or another", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await writeFile(documentPath(testInfo), await presentationDeck(longDeck("Slide")));
  const { taskReview } = await openDocument(page, testInfo);
  const tasksPage = page.locator("caffold-tasks-page");
  const viewer = taskReview.locator("caffold-pptx-viewer");
  await expect(viewer.getByText("Slide 1", { exact: true })).toBeVisible();
  await scrollToPlace(viewer, 3, 0.4);
  await expect.poll(() => readingPlace(viewer)).toEqual({ slide: 3, fraction: 0.4 });
  const wideTop = await viewer.evaluate((element) => element.scrollTop);

  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(viewer).toBeHidden();
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(viewer.getByText("Slide 4", { exact: true })).toBeVisible();
  await expect.poll(() => readingPlace(viewer)).toEqual({ slide: 3, fraction: 0.4 });

  // Narrower slides are shorter, so the same pixels would reach another slide.
  // At this width the open file has the view's width beside the folded list.
  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await page.setViewportSize({ width: 700, height: 800 });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(viewer.getByText("Slide 4", { exact: true })).toBeVisible();
  await expect.poll(() => readingPlace(viewer)).toEqual({ slide: 3, fraction: 0.4 });
  expect(await viewer.evaluate((element) => element.scrollTop)).toBeLessThan(wideTop - 100);
});

test("stays on the slide it was reading when the deck changes", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await writeFile(documentPath(testInfo), await presentationDeck(longDeck("Slide")));
  const { taskReview } = await openDocument(page, testInfo, "preview", {
    // When the working-tree status arrives it reloads the viewer, which reads
    // the deck again if the navigator has listed it by then.
    beforeOpen: () => page.route(/\/api\/git\/status(?:\?|$)/, () => {}),
  });
  const viewer = taskReview.locator("caffold-pptx-viewer");
  const navigator = taskReview.locator("caffold-file-navigator");
  // The refresh below reports a change only to a file the navigator has
  // listed and selected.
  await expect(
    navigator.locator(`button[data-file-tree-path="src/${documentRoute(testInfo)}"]`),
  ).toHaveAttribute("aria-current", "true");
  await expect(viewer.getByText("Slide 1", { exact: true })).toBeVisible();
  await scrollToPlace(viewer, 3, 0.4);
  await expect.poll(() => readingPlace(viewer)).toEqual({ slide: 3, fraction: 0.4 });

  await writeFile(documentPath(testInfo), await presentationDeck(longDeck("Revised")));
  await navigator.evaluate((element) =>
    element.requestRefresh({ selected: true, allDirectories: true }));

  await expect(viewer.getByText("Revised 4", { exact: true })).toBeVisible();
  await expect.poll(() => readingPlace(viewer)).toEqual({ slide: 3, fraction: 0.4 });
});

// The room the viewer gives the deck, and the drawn size of each slide.
function deckLayout(viewer) {
  return viewer.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      room: {
        width: element.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight),
        height: element.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom),
      },
      slides: [...element.shadowRoot.querySelector(".pptx-viewer-document").shadowRoot
        .querySelectorAll(".pptx-viewer-slides > [data-slide-index]")].map((slide) => {
        const box = slide.getBoundingClientRect();
        return { width: box.width, height: box.height };
      }),
    };
  });
}

test("Zoom fits a slide to the width or the whole slide to the viewer, or draws it at a percent of its size", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  // A short window, so a whole slide needs less than the width allows.
  await page.setViewportSize({ width: 1280, height: 520 });
  await writeFile(documentPath(testInfo), await presentationDeck(longDeck("Slide")));
  const { taskReview } = await openDocument(page, testInfo);
  const viewer = taskReview.locator("caffold-pptx-viewer");
  await expect(viewer).toHaveAttribute("data-render-state", "pptx");
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  await fileViewer.getByRole("button", { name: "Zoom", exact: true }).click();
  const zoom = fileViewer.locator("caffold-zoom-control");
  const percent = zoom.getByRole("textbox", { name: "Zoom percent" });

  const fitted = await deckLayout(viewer);
  expect(Math.abs(fitted.slides[0].width - Math.min(fitted.room.width, SLIDE_WIDTH))).toBeLessThanOrEqual(1);
  await expect(percent).toHaveValue(`${Math.round((fitted.slides[0].width / SLIDE_WIDTH) * 100)}%`);

  await zoom.getByRole("button", { name: "Fit page" }).click();
  await expect.poll(async () => {
    const layout = await deckLayout(viewer);
    return Math.abs(layout.slides[0].height - Math.min(layout.room.height, 540)) <= 1;
  }).toBe(true);
  const whole = (await deckLayout(viewer)).slides[0];
  expect(whole.width).toBeLessThan(fitted.slides[0].width);
  await expect(percent).toHaveValue(`${Math.round((whole.width / SLIDE_WIDTH) * 100)}%`);

  await scrollToPlace(viewer, 3, 0.4);
  await expect.poll(() => readingPlace(viewer)).toEqual({ slide: 3, fraction: 0.4 });
  await percent.fill("150");
  await percent.press("Enter");
  await expect.poll(async () => (await deckLayout(viewer)).slides[3].width).toBeCloseTo(SLIDE_WIDTH * 1.5, 0);
  await expect.poll(async () => {
    const place = await readingPlace(viewer);
    return place.slide === 3 && Math.abs(place.fraction - 0.4) <= 0.02;
  }).toBe(true);
  expect(await viewer.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
});
