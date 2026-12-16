import test from "node:test";
import assert from "node:assert/strict";
import {
  bounds, boxFrames, center, fit, place, savedView, saveView, selectedPreset,
  sliderPosition, sliderZoom, step,
} from "./geometry.js";

function card(issueId, row, column, height) {
  return { issueId, row, column, width: 208, height };
}

test("a signed sparse grid uses each row's tallest card and keeps the origin", () => {
  const { boxes, origin } = place([
    card("a", -2, 0, 60),
    card("b", -2, -1, 220),
    card("c", 0, 0, 70),
    card("d", 1, 1, 120),
    card("e", 100000, 0, 300),
  ]);
  assert.deepEqual(center(origin), { x: 104, y: 35 });
  assert.equal(boxes.get("a").y, -484);
  assert.equal(boxes.get("b").x, -336);
  assert.equal(boxes.get("d").y, 142);
  assert.equal(boxes.get("d").x, 336);
  assert.equal(boxes.get("e").y, 100000 * 192 - 50);
  assert.equal(boxes.size, 5);
});

test("frames follow measured members even far from the origin and ignore gaps", () => {
  const cards = new Map([
    ["a", { x: -1200, y: -360, width: 208, height: 110 }],
    ["b", { x: -528, y: -360, width: 208, height: 180 }],
    ["c", { x: -864, y: -360, width: 208, height: 240 }],
  ]);
  const members = [
    { issueId: "a", boxId: "review" },
    { issueId: "b", boxId: "review" },
    { issueId: "c", boxId: "other" },
    { issueId: "closed", boxId: "empty" },
  ];
  const frames = boxFrames(members, cards, 16);
  assert.deepEqual(frames.get("review"), { x: -1212, y: -400, width: 904, height: 232 });
  assert.deepEqual(frames.get("other"), { x: -876, y: -400, width: 232, height: 292 });
  assert.equal(frames.size, 2);
  const enlarged = boxFrames([{ issueId: "a", boxId: "review" }], cards, 20);
  assert.deepEqual(enlarged.get("review"), { x: -1215, y: -410, width: 238, height: 175 });
  assert.equal(boxFrames([{ issueId: "a", boxId: null }], cards, 16).size, 0);
  assert.equal(cards.get("a").x, -1200);
});

test("fit includes the empty origin, connection labels and padding without imposing the slider floor", () => {
  const { boxes, origin } = place([card("a", 0, 12, 74)]);
  const rect = bounds(origin, [...boxes.values(), { x: -10, y: -40, width: 104, height: 18 }]);
  assert.deepEqual(rect, { x: -10, y: -40, width: 4250, height: 160 });
  assert.deepEqual(fit(rect, { width: 388, height: 500 }), { x: 2115, y: 40, zoom: 0.08 });
  assert.equal(step(0.08, true), 0.1);
  assert.equal(step(0.333, false), 0.33);
  assert.equal(step(1, true), 1.25);
  assert.equal(step(4, true), 4);
});

test("the current center and zoom select a preset, with fit winning at the origin", () => {
  const { origin } = place([]);
  const fitted = fit(origin, { width: 800, height: 600 });
  assert.equal(selectedPreset(fitted, origin, fitted), "fit");
  assert.equal(selectedPreset({ ...fitted, zoom: 2 }, origin, fitted), "origin");

  const shifted = { x: 12, y: -30, zoom: 0.08 };
  assert.equal(selectedPreset(shifted, origin, shifted), "fit");
  assert.equal(selectedPreset({ ...shifted, zoom: 0.09 }, origin, shifted), "");
  assert.equal(selectedPreset(fitted, origin, shifted), "origin");
  assert.equal(selectedPreset({ ...fitted, x: fitted.x + 2 }, origin, shifted), "");
});

test("only half a screen pixel of rounding can separate matching centers", () => {
  const { origin } = place([]);
  const fitted = { x: -20, y: 42, zoom: 0.25 };
  assert.equal(selectedPreset({ ...fitted, y: 44 }, origin, fitted), "fit");
  assert.equal(selectedPreset({ ...fitted, y: 45 }, origin, fitted), "");
  const enlarged = { ...center(origin), zoom: 4 };
  assert.equal(selectedPreset({ ...enlarged, x: 104.125 }, origin, fitted), "origin");
  assert.equal(selectedPreset({ ...enlarged, x: 104.25 }, origin, fitted), "");
});

test("the slider has a continuous scale on each side of 100% and clamps tiny fits", () => {
  assert.equal(sliderPosition(0.03), 0);
  for (const [position, zoom] of [[0, 0.1], [500, 1], [750, 2], [1000, 4]]) {
    assert.equal(sliderZoom(position), zoom);
    assert.equal(sliderPosition(zoom), position);
  }
  for (const position of [1, 225, 499, 501, 648, 999]) {
    assert.equal(sliderPosition(sliderZoom(position)), position);
  }
});

test("viewport storage is local to each bot and access failures are harmless", (t) => {
  const store = new Map();
  const old = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "localStorage", old);
    else delete globalThis.localStorage;
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => store.get(key),
      setItem: (key, value) => store.set(key, value),
    },
  });
  const v = { x: -903.5, y: 283, zoom: 1.5 };
  saveView("a", v);
  assert.deepEqual(savedView("a"), v);
  assert.equal(savedView("b"), null);
  saveView("a", { ...v, zoom: 0 });
  assert.equal(savedView("a"), null);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("disabled");
    },
  });
  saveView("b", v);
  assert.equal(savedView("b"), null);
});

test("lists reserve one column with a minimum row height even without any cards", () => {
  const list = { listId: "l", row: -2, column: 2, rowSpan: 2 };

  const empty = place([], [list]);
  assert.deepEqual(empty.lists.get("l"), { x: 660, y: -424, width: 232, height: 364 });

  const mixed = place([card("a", -2, 0, 156), card("b", -1, 0, 50)], [list]);
  assert.deepEqual(mixed.lists.get("l"), { x: 660, y: -460, width: 232, height: 400 });
  assert.equal(mixed.boxes.get("b").y, -192);

  const distant = place([], [{ ...list, row: -100000000, rowSpan: 100000001 }], 20);
  assert.deepEqual(distant.lists.get("l"), {
    x: 657, y: -19200000050, width: 238, height: 19200000185,
  });
});
