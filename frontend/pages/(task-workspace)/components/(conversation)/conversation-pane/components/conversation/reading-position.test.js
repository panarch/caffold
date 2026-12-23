import assert from "node:assert/strict";
import test from "node:test";

import { ConversationReadingPosition } from "./reading-position.js";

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
    toggleAttribute() {},
    scrollTop: 0, scrollHeight: 800, clientHeight: 200,
    getBoundingClientRect: () => ({ top: 0, bottom: 200 }),
  };
  const surface = { scroller, column: {}, list: { children: [], getBoundingClientRect: () => ({ top: 0 }) } };
  const reader = new ConversationReadingPosition({
    surface: () => surface, markdownLoading: () => false, replacement: () => null, estimatedAnchor: () => null, resized() {},
  });
  reader.redraw("a", null, () => {});
  assert.equal(scroller.scrollTop, 0);
  reader.holdDisclosure(30, true, () => assert.fail("the old summary was read"));

  reader.redraw("b", null, () => {});
  assert.equal(observers[0].disconnected, true);
  assert.deepEqual(canceled, [1]);
  scroller.scrollTop = -80;
  reader.scrolled();
  scroller.scrollHeight = 900;
  observers[0].deliver();
  assert.equal(scroller.scrollTop, -80);

  reader.redraw("a", null, () => {});
  assert.equal(scroller.scrollTop, 0);
  assert.equal(observers[1].disconnected, true);
  scroller.scrollHeight = 1000;
  reader.holdDisclosure(40, true, () => ({ open: true, top: 15 }));
  observers[0].deliver();
  frames[0]();
  assert.equal(scroller.scrollTop, 0);
  frames[1]();
  assert.equal(scroller.scrollTop, -25);

  reader.suspend();
  assert.equal(observers[2].disconnected, true);
  reader.toBottom();
  observers[2].deliver();
  assert.equal(scroller.scrollTop, -25);
  reader.redraw("b", null, () => {});
  assert.equal(scroller.scrollTop, -80);
});

test("Markdown finishing inside a redraw leaves the pressed disclosure in place", async (t) => {
  const originalWindow = globalThis.window;
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });
  globalThis.window = {
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  };
  const scroller = {
    toggleAttribute() {},
    scrollTop: 0, clientHeight: 200,
    getBoundingClientRect: () => ({ top: 0, bottom: 200 }),
  };
  const surface = { scroller, column: {}, list: { children: [], getBoundingClientRect: () => ({ top: 0 }) } };
  let loading = false;
  const reader = new ConversationReadingPosition({
    surface: () => surface, markdownLoading: () => loading, estimatedAnchor: () => null,
  });
  await reader.redraw("a", null, () => {});

  // At the bottom, then reading back with another Markdown block still loading.
  for (const start of [0, -40]) {
    scroller.scrollTop = start;
    reader.scrolled();
    loading = start !== 0;
    let growth = 0;
    const top = () => 100 - growth - scroller.scrollTop;
    const pressed = top();
    reader.holdDisclosure(pressed, true, () => ({ open: true, top: top() }));
    await reader.redraw("a", "preserve", async () => {
      growth = 100;
      reader.markdownRendered();
      await Promise.resolve();
      growth = 90;
    });
    assert.equal(top(), pressed);
    await reader.redraw("a", "live", () => {});
    assert.equal(top(), pressed);
  }
});

test("a request for the bottom supersedes a place held for prepended Markdown", () => {
  const scroller = {
    toggleAttribute() {},
    scrollTop: 0, scrollHeight: 800, clientHeight: 200,
    getBoundingClientRect: () => ({ top: 0, bottom: 200 }),
  };
  const surface = { scroller, column: {}, list: { children: [], getBoundingClientRect: () => ({ top: 0 }) } };
  let loading = false;
  const reader = new ConversationReadingPosition({
    surface: () => surface,
    markdownLoading: () => loading,
    replacement: () => null, estimatedAnchor: () => null, resized() {},
  });
  reader.redraw("a", null, () => {});
  scroller.scrollTop = -180;
  reader.scrolled();

  reader.redraw("a", "prepend", () => {
    loading = true;
    scroller.scrollHeight = 1000;
  });
  assert.equal(scroller.scrollTop, -180, "prepended history keeps a bottom-relative offset");
  reader.toBottom();
  assert.equal(scroller.scrollTop, 0);

  loading = false;
  scroller.scrollHeight = 1100;
  reader.markdownRendered();
  assert.equal(scroller.scrollTop, 0);
});

test("leaving during repeated Markdown updates releases the hold for the next task", async () => {
  const scroller = {
    toggleAttribute() {},
    scrollTop: 0,
    clientHeight: 200,
    getBoundingClientRect: () => ({ top: 0, bottom: 200 }),
  };
  const surface = {
    scroller,
    column: {},
    list: { children: [], getBoundingClientRect: () => ({ top: 0 }) },
  };
  let loading = false;
  const reader = new ConversationReadingPosition({
    surface: () => surface,
    markdownLoading: () => loading,
    estimatedAnchor: () => null,
  });

  await reader.redraw("a", null, () => {});
  scroller.scrollTop = -180;
  reader.scrolled();
  loading = true;
  await reader.redraw("a", "prepend", () => {});
  // Reflow during loading must not become a new reading position.
  scroller.scrollTop = -110;
  await reader.redraw("a", "live", () => {});
  assert.equal(scroller.scrollTop, -180);

  reader.suspend();
  loading = false;
  reader.markdownRendered();
  await reader.redraw("b", null, () => {});
  assert.equal(scroller.scrollTop, 0);
  await reader.redraw("a", null, () => {});
  assert.equal(scroller.scrollTop, -180);
});

test("leaving before a Lit update settles cannot restore an old task", async () => {
  const reader = new ConversationReadingPosition({
    surface() {
      assert.fail("left");
    },
  });
  const update = reader.redraw("old", "live", () => Promise.resolve());
  reader.suspend();
  await update;
  assert.equal(reader.hasPlace("old"), false);
});
