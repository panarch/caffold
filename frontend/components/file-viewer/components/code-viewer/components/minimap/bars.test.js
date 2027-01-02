import assert from "node:assert/strict";
import test from "node:test";

import { minimapBars, minimapRemovals } from "./bars.js";

const line = (text, { rows = 1, added = false } = {}) => ({ text, rows, added });

test("draws one bar for each row, where its text starts and ends", () => {
  const lines = [
    line("fn plan() {"),
    line("    keep();"),
    line(""),
    line("\tkeep();"),
    line("}  "),
  ];
  const columns = "    keep();".length;

  assert.deepEqual(minimapBars(lines, 100), [
    { start: 0, length: 1, added: false },
    { start: 4 / columns, length: 7 / columns, added: false },
    { start: 0, length: 0, added: false },
    { start: 4 / columns, length: 7 / columns, added: false },
    { start: 0, length: 1 / columns, added: false },
  ]);
});

test("draws a wrapped line as the rows it takes, each as added as the line", () => {
  const bars = minimapBars(
    [line("short"), line("x".repeat(25), { rows: 3, added: true })],
    100,
  );

  assert.deepEqual(bars, [
    { start: 0, length: 5 / 9, added: false },
    { start: 0, length: 1, added: true },
    { start: 0, length: 1, added: true },
    { start: 0, length: 7 / 9, added: true },
  ]);
});

test("ends a row past the map's columns at its edge", () => {
  const [wide, far] = minimapBars([line("x".repeat(500)), line(" ".repeat(200) + "x")], 100);

  assert.deepEqual(wide, { start: 0, length: 1, added: false });
  assert.deepEqual(far, { start: 1, length: 0, added: false });
});

test("gives neighbors one bar when the rows outnumber the bars, an added row before the first", () => {
  const lines = Array.from({ length: 12 }, (_, index) => line("x".repeat(index + 1)));
  lines[5].added = true;

  const bars = minimapBars(lines, 4);

  assert.deepEqual(
    bars.map(({ length, added }) => [Math.round(length * 12), added]),
    [[1, false], [6, true], [7, false], [10, false]],
  );
});

test("places a removal below the rows of the line it follows, from the first bar to the last", () => {
  const lines = [line("one"), line("two", { rows: 3 }), line("three")];

  assert.deepEqual(minimapRemovals(lines, [0, 1, 2, 3], 5), [0, 1, 4, 5]);
});

test("places a removal among rows that share a bar at the bar's top, once for each bar", () => {
  const lines = Array.from({ length: 12 }, () => line("keep();"));

  assert.deepEqual(minimapRemovals(lines, [0, 2, 3, 7, 8, 12], 4), [0, 1, 2, 4]);

  // Ten rows over four bars start them at rows 0, 2, 5 and 7.
  assert.deepEqual(
    Array.from({ length: 11 }, (_, after) => minimapRemovals(lines.slice(2), [after], 4)[0]),
    [0, 0, 1, 1, 1, 2, 2, 3, 3, 3, 4],
  );
});
