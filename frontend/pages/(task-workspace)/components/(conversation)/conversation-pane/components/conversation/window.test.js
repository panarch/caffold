import assert from "node:assert/strict";
import test from "node:test";

import { ConversationWindow } from "./window.js";

test("window offsets include real gaps and allow isolated controls", () => {
  const layout = new ConversationWindow();
  const rows = Array.from({ length: 12 }, (_, i) => ({
    key: String(i),
    estimate: i === 4 ? 300 : 20,
    joined: i === 2 || i === 3,
  }));
  assert.deepEqual(layout.range(0, 100), { indices: [], before: 0, after: 0 });
  layout.reset(rows);
  layout.measure(400, 10, [
    ["stale", 22],
    ["2", 0],
  ]);
  assert.equal(layout.offset("0"), 0);
  assert.equal(layout.offset("3"), 70);
  assert.equal(layout.offset("4"), 100);
  assert.deepEqual(layout.anchorAt(-15), { key: "0", offset: 15 });
  assert.deepEqual(layout.anchorAt(290), { key: "4", offset: -190 });
  assert.equal(layout.height, 610);
  assert.deepEqual(layout.range(200, 50), { indices: [4], before: 100, after: 210 });
  const range = layout.range(200, 50, ["0", "10", "4", "0", "stale"]);
  assert.deepEqual(range, { indices: [0, 1, 3, 4, 5, 9, 10, 11], before: 0, after: 0 });
  assert.equal(layout.skipped(0, 4), 70);
  assert.equal(layout.skipped(1, 2), null);
  assert.equal(layout.range(600, 30).indices.at(-1), 11);
  assert.deepEqual(layout.range(570, 30), layout.range(550, 30));
  assert.equal(layout.measure(400, 10, [["3", 40]]), true);
  assert.equal(layout.measure(400, 10, [["3", 40]]), false);
  assert.equal(layout.offset("4"), 120);
  layout.reset(rows.slice(1));
  assert.equal(layout.offset("0"), undefined);
  assert.equal(layout.offset("4"), 90);
  layout.measure(300, 10, []);
  assert.equal(layout.offset("4"), 70);
  layout.reset([]);
  assert.equal(layout.height, 0);
});

test("a different font clears the heights of rows outside the measured window", () => {
  const layout = new ConversationWindow();
  layout.reset([
    { key: "first", estimate: 40, joined: false },
    { key: "last", estimate: 40, joined: false },
  ]);
  layout.measure(
    400,
    10,
    [
      ["first", 60],
      ["last", 70],
    ],
    "small",
  );
  assert.equal(layout.height, 140);
  layout.measure(400, 10, [["last", 90]], "large");
  assert.equal(layout.offset("last"), 50);
  assert.equal(layout.height, 140);
  layout.measure(400, 10, [["first", 80]], "large");
  assert.equal(layout.height, 180);
});
