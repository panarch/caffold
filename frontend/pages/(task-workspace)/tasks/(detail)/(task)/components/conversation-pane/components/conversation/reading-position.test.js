import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  installCustomElementUnitRegistry,
} from "../../../../../../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
const { ConversationReadingPosition } = await import("./reading-position.js");
after(() => registry.restore());

test("released resize and disclosure callbacks cannot move a reused scrollport", (t) => {
  const observers = [];
  const frames = [];
  const canceled = [];
  const originalWindow = globalThis.window;
  const originalObserver = globalThis.ResizeObserver;
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    if (originalObserver === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = originalObserver;
  });
  globalThis.window = {
    requestAnimationFrame: (callback) => frames.push(callback),
    cancelAnimationFrame: (id) => canceled.push(id),
  };
  globalThis.ResizeObserver = class {
    constructor(callback) {
      this.deliver = callback;
      observers.push(this);
    }
    observe() {}
    disconnect() { this.disconnected = true; }
  };
  const scroller = {
    scrollTop: 0, scrollHeight: 800, clientHeight: 200,
    getBoundingClientRect: () => ({ top: 0, bottom: 200 }),
  };
  const surface = { scroller, column: {}, flow: { getAnimations: () => [] }, list: { children: [] } };
  const reader = new ConversationReadingPosition({
    surface: () => surface, markdownLoading: () => false, groupHolding: () => null,
  });
  reader.redraw("a", null, () => {});
  assert.equal(scroller.scrollTop, 600);
  reader.holdDisclosure(30, true, () => assert.fail("the old summary was read"));

  reader.redraw("b", null, () => {});
  assert.equal(observers[0].disconnected, true);
  assert.deepEqual(canceled, [1]);
  scroller.scrollTop = 80;
  reader.scrolled();
  scroller.scrollHeight = 900;
  observers[0].deliver();
  assert.equal(scroller.scrollTop, 80);

  reader.redraw("a", null, () => {});
  assert.equal(scroller.scrollTop, 700);
  assert.equal(observers[1].disconnected, true);
  scroller.scrollHeight = 1000;
  reader.holdDisclosure(40, true, () => ({ open: true, top: 65 }));
  observers[0].deliver();
  frames[0]();
  assert.equal(scroller.scrollTop, 700);
  frames[1]();
  assert.equal(scroller.scrollTop, 725);

  reader.suspend();
  assert.equal(observers[2].disconnected, true);
  reader.toBottom();
  observers[2].deliver();
  assert.equal(scroller.scrollTop, 725);
  reader.redraw("b", null, () => {});
  assert.equal(scroller.scrollTop, 80);
});

test("a request for the bottom supersedes a place held for prepended Markdown", () => {
  const scroller = {
    scrollTop: 0, scrollHeight: 800, clientHeight: 200,
    getBoundingClientRect: () => ({ top: 0, bottom: 200 }),
  };
  const surface = { scroller, column: {}, flow: { getAnimations: () => [] }, list: { children: [] } };
  let loading = false;
  const reader = new ConversationReadingPosition({
    surface: () => surface,
    markdownLoading: () => loading,
    groupHolding: () => null,
  });
  reader.redraw("a", null, () => {});
  scroller.scrollTop = 180;
  reader.scrolled();

  reader.redraw("a", "prepend", () => {
    loading = true;
    scroller.scrollHeight = 1000;
  });
  assert.equal(scroller.scrollTop, 380, "with no event anchor, keep the height added above the reader");
  reader.toBottom();
  assert.equal(scroller.scrollTop, 800);

  loading = false;
  scroller.scrollHeight = 1100;
  reader.markdownRendered({ before: null, nextScrollHeight: 1100 });
  assert.equal(scroller.scrollTop, 900);
});
