import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./pdf-viewer.js");
const pdfViewer = registry.element("caffold-pdf-viewer").prototype;
after(() => registry.restore());

// A viewer drawing a document, ready to be handed another file.
function drawingViewer() {
  const opened = [];
  return {
    opened,
    owner: {
      generation: 4,
      renderState: "pdf",
      shown: { forget() {} },

      release() {
        pdfViewer.release.call(this);
      },

      open(generation, file) {
        opened.push({ generation, file });
      },
    },
  };
}

test("lets go of the document shown and opens the file it is handed", () => {
  const { owner, opened } = drawingViewer();
  const file = Promise.resolve(new Blob(["bytes"]));

  owner.file = { file, newerCopy: false };
  pdfViewer.willUpdate.call(owner, new Map([["file", null]]));

  assert.equal(owner.renderState, "loading", "it says the file is loading until it is drawn");
  assert.deepEqual(opened, [{ generation: 5, file }], "the document shown before is let go of first");
});

test("opens a file it is handed where its owner says it was read, and a newer copy where it was", () => {
  const { owner } = drawingViewer();
  const kept = { page: 2, fraction: 0.5 };
  const read = { page: 4, fraction: 0.1 };
  owner.readingAnchor = read;

  owner.position = kept;
  owner.file = { file: Promise.resolve(new Blob(["copy"])), newerCopy: true };
  pdfViewer.willUpdate.call(owner, new Map([["file", null]]));
  assert.equal(owner.readingAnchor, read);

  owner.file = { file: Promise.resolve(new Blob(["other"])), newerCopy: false };
  pdfViewer.willUpdate.call(owner, new Map([["file", null]]));
  assert.equal(owner.readingAnchor, kept);

  owner.position = null;
  owner.file = { file: Promise.resolve(new Blob(["third"])), newerCopy: false };
  pdfViewer.willUpdate.call(owner, new Map([["file", null]]));
  assert.equal(owner.readingAnchor, null, "a file kept nowhere opens at its top");
});

test("records where the document is read only while it is drawn and on the page", () => {
  // Two pages of 500 below 16 of padding, scrolled a quarter into the second.
  const page = (offset) => ({
    getBoundingClientRect: () => ({ top: offset - 641, bottom: offset - 641 + 500, height: 500 }),
  });
  const owner = {
    renderState: "pdf",
    isConnected: true,
    readingAnchor: null,
    pages: [{ element: page(16) }, { element: page(516) }],
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ top: 0 }),
    pageElements() {
      return pdfViewer.pageElements.call(this);
    },
  };

  pdfViewer.recordReading.call(owner);
  assert.deepEqual(owner.readingAnchor, { page: 1, fraction: 0.25 });

  for (const change of [{ renderState: "loading" }, { isConnected: false }]) {
    const stale = { ...owner, ...change, readingAnchor: null };
    pdfViewer.recordReading.call(stale);
    assert.equal(stale.readingAnchor, null);
  }
});

test("cancels page renders and tears down the loading task when released", () => {
  const cancelled = [];
  const disconnected = [];
  let destroyed = 0;
  const owner = {
    generation: 2,
    pages: [
      { task: { cancel: () => cancelled.push("first") } },
      { task: null },
    ],
    visiblePages: new Set(),
    pageObserver: { disconnect: () => disconnected.push("pages") },
    widthObserver: { disconnect: () => disconnected.push("width") },
    loadingTask: { destroy: () => (destroyed += 1, Promise.resolve()) },
    shown: { forget() {} },
  };

  pdfViewer.release.call(owner);

  assert.deepEqual(cancelled, ["first"]);
  assert.deepEqual(disconnected, ["pages", "width"]);
  assert.equal(destroyed, 1);
  assert.equal(owner.generation, 3);
  assert.equal(owner.pages, null);
  assert.equal(owner.loadingTask, null);
  assert.equal(owner.pageObserver, null);
});

test("tears down a loading task that never produced a document", () => {
  let destroyed = 0;
  const owner = {
    generation: 1,
    loadingTask: { destroy: () => (destroyed += 1, Promise.resolve()) },
    shown: { forget() {} },
  };

  pdfViewer.release.call(owner);

  assert.equal(destroyed, 1);
});

test("treats a replaced generation or a detached viewer as stale", () => {
  assert.equal(pdfViewer.isCurrent.call({ isConnected: true, generation: 3 }, 3), true);
  assert.equal(pdfViewer.isCurrent.call({ isConnected: true, generation: 4 }, 3), false);
  assert.equal(pdfViewer.isCurrent.call({ isConnected: false, generation: 3 }, 3), false);
});

test("does not redraw a page at a width it already rendered", async () => {
  const record = {
    element: { clientWidth: 600 },
    viewport: { width: 600 },
    renderedWidth: 600,
    task: null,
    page: {
      getViewport: () => assert.fail("an unchanged width must not re-render"),
    },
  };

  await pdfViewer.drawPage.call({ isConnected: true, generation: 1 }, 1, record);

  assert.equal(record.renderedWidth, 600);
});

test("skips a page that has no layout box yet", async () => {
  const record = {
    element: { clientWidth: 0 },
    viewport: { width: 600 },
    renderedWidth: 0,
    task: null,
    page: {
      getViewport: () => assert.fail("a page without width must not render"),
    },
  };

  await pdfViewer.drawPage.call({ isConnected: true, generation: 1 }, 1, record);

  assert.equal(record.renderedWidth, 0);
});

test("ignores page observations from a replaced generation", () => {
  const owner = {
    isConnected: true,
    generation: 5,
    pages: [{ element: { id: "page" } }],
    visiblePages: new Set(),
    isCurrent(generation) {
      return pdfViewer.isCurrent.call(this, generation);
    },
    drawPage: () => assert.fail("a stale observation must not draw"),
  };

  pdfViewer.observePages.call(owner, 4, [
    { target: owner.pages[0].element, isIntersecting: true },
  ]);

  assert.equal(owner.visiblePages.size, 0);
});

test("draws the visible pages again for a new zoom only once the slider is let go", () => {
  const redrawn = [];
  const owner = {
    generation: 3,
    zoomDragging: true,
    zoomPlace: null,
    dataset: {},
    redrawVisiblePages: (generation) => redrawn.push(generation),
  };

  pdfViewer.updated.call(owner, new Map([["zoom", { fit: "width" }]]));
  assert.deepEqual(redrawn, [], "a held slider leaves the pictures drawn");

  owner.zoomDragging = false;
  pdfViewer.updated.call(owner, new Map([["zoomDragging", true]]));
  assert.deepEqual(redrawn, [3]);

  pdfViewer.updated.call(owner, new Map([["zoom", { percent: 150 }]]));
  assert.deepEqual(redrawn, [3, 3], "a zoom chosen any other way is drawn at once");
});

test("draws no page that comes into view while the slider is held", async () => {
  const record = {
    element: { clientWidth: 900 },
    viewport: { width: 612, height: 792 },
    renderedWidth: 600,
    task: null,
    page: {
      getViewport: () => assert.fail("a held slider must not draw a page"),
    },
  };

  await pdfViewer.drawPage.call({ isConnected: true, generation: 1, zoomDragging: true }, 1, record);

  assert.equal(record.renderedWidth, 600);
});
