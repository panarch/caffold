import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./document.js");
const pptxDocument = registry.element("caffold-pptx-document").prototype;
after(() => registry.restore());

// A viewer drawing a document, ready to be handed another file.
function drawingViewer() {
  const opened = [];
  return {
    opened,
    owner: {
      isConnected: true,
      generation: 4,
      renderState: "pptx",

      release() {
        pptxDocument.release.call(this);
      },

      open(generation, file) {
        opened.push({ generation, file });
      },
    },
  };
}

function control(localName, attributes, text) {
  const values = new Map(Object.entries(attributes));
  return {
    localName,
    textContent: text,
    innerText: text,
    getAttribute: (name) => values.get(name) ?? null,
    getClientRects: () => [{}],
    querySelectorAll: () => [],
    focus() {},
    click() {},
  };
}

function slide(index, controls) {
  return {
    dataset: { slideIndex: `${index}` },
    querySelectorAll: () => controls,
  };
}

function deckViewer(slides) {
  const controls = slides.flatMap((entry) => entry.querySelectorAll());
  const root = {
    querySelectorAll: () => slides,
    contains: (element) => controls.includes(element),
  };
  return {
    root,
    owner: {
      renderRoot: root,
      scrollContainer: { id: "viewer-scrollport" },
      isConnected: true,
      hidden: false,
      renderState: "pptx",
    },
  };
}

test("lets go of the deck shown and opens the file it is handed", () => {
  const { owner, opened } = drawingViewer();
  const file = Promise.resolve(new Blob(["bytes"]));

  owner.file = { file, newerCopy: false };
  pptxDocument.willUpdate.call(owner, new Map([["file", null]]));

  assert.equal(owner.renderState, "loading", "it says the file is loading until it is drawn");
  assert.deepEqual(opened, [{ generation: 5, file }], "the deck shown before is let go of first");
});

test("offers the links out of the deck and to other slides on the slides drawn now", () => {
  const report = control("a", {
    href: "https://example.com/report",
    target: "_blank",
    rel: "noopener noreferrer",
  }, "Quarterly report");
  const bookmark = control("a", { href: "#notes" }, "Notes");
  const jump = control("span", { role: "link", title: "Go to slide 3", "data-caffold-slide-target": "3" }, "Appendix");
  const tooltip = control("span", { role: "link", title: "Back to the start" }, "Summary");
  const bare = control("span", { role: "link", title: "Go to slide 1", "data-caffold-slide-target": "1" }, " ");
  // Whole shapes the renderer links, out of the deck and to another slide.
  const diagram = control("div", { role: "link", title: "https://example.com/diagram" }, "");
  const button = control("div", { role: "link", title: "mailto:team@example.com" }, "Write to us");
  const { owner, root } = deckViewer([
    slide(0, [report, bookmark]),
    slide(4, [jump, tooltip, bare, diagram, button]),
  ]);
  const fileViewer = { id: "file-viewer" };

  const scope = pptxDocument.actionHintScope.call(owner, {
    scopeId: "review:viewer:document",
    actions: { link: "link.open" },
    clipRoots: [fileViewer],
  });

  assert.deepEqual(scope.targets.map(({ id, label }) => ({ id, label })), [
    {
      id: "review:viewer:document:slide:0:link:0",
      label: "Open Quarterly report in a new tab",
    },
    {
      id: "review:viewer:document:slide:4:link:0",
      label: "Go to Appendix (slide 3)",
    },
    {
      id: "review:viewer:document:slide:4:link:1",
      label: "Go to Summary",
    },
    {
      id: "review:viewer:document:slide:4:link:2",
      label: "Go to slide 1",
    },
    {
      id: "review:viewer:document:slide:4:link:3",
      label: "Open https://example.com/diagram",
    },
    {
      id: "review:viewer:document:slide:4:link:4",
      label: "Open Write to us",
    },
  ]);
  assert.deepEqual(scope.targets[0].clipRoots, [owner, fileViewer]);
  // Link invalidation belongs to the document; scrolling belongs to its host viewer.
  assert.deepEqual(scope.mutationRoots, [owner, root]);
  assert.deepEqual(scope.scrollRoots, [owner.scrollContainer]);
});

test("offers no links before the deck is drawn or without a link action", () => {
  const { owner } = deckViewer([
    slide(0, [control("a", { href: "https://example.com", target: "_blank" }, "Site")]),
  ]);

  assert.deepEqual(pptxDocument.actionHintScope.call(owner, {
    scopeId: "review:viewer:document",
  }).targets, []);

  owner.renderState = "loading";
  assert.deepEqual(pptxDocument.actionHintScope.call(owner, {
    scopeId: "review:viewer:document",
    actions: { link: "link.open" },
  }).targets, []);
});

test("names each slide's place in order, and none before the deck is drawn", () => {
  const places = [{ dataset: { slideIndex: "0" } }, { dataset: { slideIndex: "1" } }];
  const asked = [];
  const container = {
    querySelectorAll(selector) {
      asked.push(selector);
      return places;
    },
  };

  assert.deepEqual(pptxDocument.pages.call({ container }), places);
  assert.deepEqual(asked, [":scope > [data-slide-index]"], "only the list's own items");
  assert.deepEqual(pptxDocument.pages.call({ container: null }), []);
});

test("stops watching slides and drawing them when released", () => {
  const events = [];
  const owner = {
    generation: 2,
    slideObserver: { disconnect: () => events.push("disconnect") },
    viewer: { destroy: () => events.push("destroy") },
    container: {},
  };

  pptxDocument.release.call(owner);

  assert.deepEqual(events, ["disconnect", "destroy"]);
  assert.equal(owner.generation, 3);
  assert.equal(owner.slideObserver, null);
  assert.equal(owner.viewer, null);
  assert.equal(owner.container, null);
});

// A deck of 960 by 540 slides drawn into a container, in `room`.
function zoomingDeck(zoom, room = { width: 1200, height: 400 }) {
  return {
    zoom,
    room,
    container: { style: { width: "", maxWidth: "" } },
    slideSize: { width: 960, height: 540 },
  };
}

test("fits the slides by the container's width, which never makes a slide larger", () => {
  const deck = zoomingDeck({ fit: "width" });

  pptxDocument.zoomSlides.call(deck);

  assert.deepEqual(deck.container.style, { width: "", maxWidth: "960px" });
});

test("Fit page also keeps a slide within the room's height", () => {
  const deck = zoomingDeck({ fit: "page" }, { width: 1200, height: 270 });

  pptxDocument.zoomSlides.call(deck);
  assert.deepEqual(deck.container.style, { width: "", maxWidth: "480px" });

  deck.room = { width: 1200, height: 2000 };
  pptxDocument.zoomSlides.call(deck);
  assert.deepEqual(deck.container.style, { width: "", maxWidth: "960px" }, "a tall room leaves the width fit");
});

test("a percent draws the slides at that share of their size, past it too", () => {
  const deck = zoomingDeck({ percent: 150 });

  pptxDocument.zoomSlides.call(deck);

  assert.deepEqual(deck.container.style, { width: "1440px", maxWidth: "none" });
});

test("zooms nothing before the deck has its slides", () => {
  const deck = { ...zoomingDeck({ percent: 150 }), slideSize: null };

  pptxDocument.zoomSlides.call(deck);

  assert.deepEqual(deck.container.style, { width: "", maxWidth: "" });
});

test("names the scale the slides are drawn at once they have their place", () => {
  const container = { getBoundingClientRect: () => ({ width: 480 }) };

  assert.equal(pptxDocument.slideScale.call({ container, slideSize: { width: 960, height: 540 } }), 0.5);
  assert.equal(pptxDocument.slideScale.call({ container, slideSize: null }), null);
  assert.equal(pptxDocument.slideScale.call({ container: null, slideSize: { width: 960, height: 540 } }), null);
});
