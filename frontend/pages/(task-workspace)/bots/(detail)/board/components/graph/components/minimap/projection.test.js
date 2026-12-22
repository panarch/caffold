import assert from "node:assert/strict";
import test from "node:test";
import { destination, project, visibleRegion } from "./projection.js";

const canvas = { width: 1400, height: 765 };
const board = { x: -800, y: -100, width: 600, height: 1200 };

test("a tall board stays centered without stretching to its frame or including the empty origin", () => {
  const map = project(board, canvas, canvas);
  assert.equal(map.width, 174);
  assert.equal(map.height, 218);
  assert.equal(map.scale, 198 / 1200);
  assert.deepEqual(destination(map, board, { x: 87, y: 109 }), { x: -500, y: 500 });
  assert.deepEqual(destination(map, board, { x: 0, y: 0 }), { x: -800, y: -100 });
  assert.deepEqual(destination(map, board, { x: 174, y: 218 }), { x: -200, y: 1100 });
});

test("a wide board fits the minimum and maximum frames", () => {
  const row = { x: 20, y: 5, width: 3000000, height: 100 };
  const phone = project(row, { width: 390, height: 749 }, canvas);
  assert.equal(phone.width, 126);
  assert.equal(phone.height, 94);
  assert.equal(phone.scale, 110 / 3000000);

  const desktop = project(row, { width: 1920, height: 985 }, canvas);
  assert.equal(desktop.width, 190);
  assert.equal(desktop.height, 142);
});

test("a small usable area shrinks both dimensions or waits for layout", () => {
  const map = project(board, canvas, { width: 110, height: 100 });
  assert.equal(map.width, 78);
  assert.equal(map.height, 98);

  assert.equal(project(board, canvas, { width: 0, height: 100 }), null);
  assert.equal(project(board, { width: 0, height: 0 }, canvas), null);
});

test("a tiny fit clips to the inset and a completely distant view disappears", () => {
  const map = project(board, canvas, canvas);
  const full = visibleRegion(map, { x: 0, y: 0, zoom: 0.001 }, canvas);
  assert.deepEqual(full, { x: 5, y: 5, width: 164, height: 208 });

  const outside = visibleRegion(map, { x: 2000, y: 1000, zoom: 1 }, canvas);
  assert.equal(outside, null);
});

test("a drag uses the original center even when the visible rectangle is clipped", () => {
  const box = { x: 0, y: 0, width: 154, height: 154 };
  const map = project(box, canvas, canvas);
  const view = { x: -6, y: 20, zoom: 2 };
  const part = visibleRegion(map, view, { width: 80, height: 40 });
  assert.deepEqual(part, { x: 5, y: 20, width: 19, height: 20 });

  const drag = { start: { x: 6, y: 26 }, center: view };
  assert.deepEqual(destination(map, box, { x: 10, y: 32 }, drag), { x: -2, y: 26 });
  assert.deepEqual(destination(map, box, { x: 300, y: -80 }, drag), { x: 154, y: 0 });
});
