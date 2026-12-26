import test from "node:test";
import assert from "node:assert/strict";
import {
  bounds, boxFrames, boxLayers, boxTitles, center, fit, pinchView, place, savedView, saveView,
  selectedPreset, sliderPosition, sliderZoom, step,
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
  assert.equal(boxes.get("a").y, -420);
  assert.equal(boxes.get("b").x, -248);
  assert.equal(boxes.get("d").y, 110);
  assert.equal(boxes.get("d").x, 248);
  assert.equal(boxes.get("e").y, 100000 * 160 - 50);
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
  const layers = ["review","other","empty"].map(boxId => ({ boxId }));

  const frames = boxFrames(members, cards, 16, [], new Map(), layers);
  assert.deepEqual(frames.get("review"), { x: -1212, y: -400, width: 904, height: 232 });
  assert.deepEqual(frames.get("other"), { x: -876, y: -400, width: 232, height: 292 });
  assert.equal(frames.size, 2);

  const enlarged = boxFrames([{ issueId: "a", boxId: "review" }], cards, 20, [], new Map(), layers);
  assert.deepEqual(enlarged.get("review"), { x: -1215, y: -410, width: 238, height: 175 });
  assert.equal(boxFrames([{ issueId: "a", boxId: null }], cards, 16, [], new Map(), layers).size, 0);
  assert.equal(cards.get("a").x, -1200);
});

test("a box title starts at the reading start and stops short of a narrow frame's other end", () => {
  const frames = new Map([
    ["wide", { x: -12, y: -40, width: 568, height: 172 }],
    ["narrow", { x: 324, y: 152, width: 232, height: 172 }],
    ["unmeasured", { x: 0, y: 0, width: 232, height: 100 }],
  ]);
  const sizes = new Map([
    ["wide", { width: 150, height: 27 }],
    ["narrow", { width: 400, height: 27 }],
  ]);

  assert.deepEqual(Object.fromEntries(boxTitles(frames, sizes, false, 16)), {
    wide: { x: -12, y: -40, width: 150, height: 27 },
    narrow: { x: 324, y: 152, width: 220, height: 27 },
  });

  assert.deepEqual(Object.fromEntries(boxTitles(frames, sizes, true, 20)), {
    wide: { x: 406, y: -40, width: 150, height: 27 },
    narrow: { x: 339, y: 152, width: 217, height: 27 },
  });
});

test("fit includes the empty origin, wire bounds and padding without imposing the slider floor", () => {
  const { boxes, origin } = place([card("a", 0, 12, 74)]);
  const rect = bounds(origin, [...boxes.values(), { x: -10, y: -40, width: 104, height: 18 }]);
  assert.deepEqual(rect, { x: -10, y: -40, width: 3194, height: 160 });
  assert.deepEqual(fit(rect, { width: 327, height: 500 }), { x: 1587, y: 40, zoom: 279 / 3194 });

  assert.equal(step(0.08, true), 0.1);
  assert.equal(step(0.333, false), 0.33);
  assert.equal(step(1, true), 1.25);
  assert.equal(step(4, true), 4);
});

test("a pinch keeps the same board point under a moving midpoint even at the zoom limit", () => {
  const start = { x: -100, y: 40, zoom: 2 };
  const from = { x: 60, y: -30 };
  const to = { x: 80, y: 20 };
  assert.deepEqual(pinchView(start, from, to, 0.5, 1), { x: -150, y: 5, zoom: 1 });
  assert.deepEqual(pinchView(start, from, to, 3, 1), { x: -90, y: 20, zoom: 4 });
});

test("zooming out can reach a tiny fit and zooming in starts at the restored scale", () => {
  const start = { x: 0, y: 0, zoom: 1 };
  const offset = { x: 0, y: 0 };
  assert.equal(pinchView(start, offset, offset, 0.01, 0.3).zoom, 0.1);

  const tiny = pinchView(start, offset, offset, 0.01, 0.04);
  assert.equal(tiny.zoom, 0.04);
  assert.equal(pinchView(tiny, offset, offset, 1.25, 0.08).zoom, 0.05);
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
  const list = { listId: "l", row: -2, column: 2, rowSpan: 2, joinLeft: false };

  const empty = place([], [list]);
  assert.deepEqual(empty.lists.get("l"), {
    x: 496, y: -372, width: 232, height: 332, joinedLeft: false, joinedRight: false,
  });
  assert.deepEqual(empty.listObstacles, [{ x: 496, y: -372, width: 232, height: 332 }]);

  const mixed = place([card("a", -2, 0, 156), card("b", -1, 0, 50)], [list]);
  assert.deepEqual(mixed.lists.get("l"), {
    x: 496, y: -408, width: 232, height: 368, joinedLeft: false, joinedRight: false,
  });
  assert.equal(mixed.boxes.get("b").y, -172);

  const distant = place([], [{ ...list, row: -100000000, rowSpan: 100000001 }], 20);
  assert.deepEqual(distant.lists.get("l"), {
    x: 496, y: -16000000050, width: 238, height: 16000000185, joinedLeft: false, joinedRight: false,
  });
});

test("only the right list opts into a shared boundary, independently of menu order", () => {
  const a = { listId: "a", row: 0, column: -1, rowSpan: 3, joinLeft: false };
  const b = { ...a, listId: "b", column: 0, joinLeft: true };
  const c = { ...a, listId: "c", column: 1 };
  const menu = Object.freeze([b, c, a]);
  const cards = [card("short", 0, 5, 40), card("tall", 1, 5, 190)];
  const separate = place(cards, [a, { ...b, joinLeft: false }, c]);

  const pair = place(cards, menu);
  assert.deepEqual(pair.boxes, separate.boxes);
  assert.deepEqual(pair.origin, separate.origin);
  assert.deepEqual(pair.listObstacles, [
    { x: -284, y: -40, width: 504, height: 562 },
    { x: 260, y: -40, width: 232, height: 562 },
  ]);
  assert.equal(pair.lists.get("a").width - 24, 228);
  assert.equal(pair.lists.get("a").joinedRight, true);
  assert.equal(pair.lists.get("b").x, -32);
  assert.equal(pair.lists.get("b").joinedLeft, true);
  assert.equal(pair.lists.get("b").joinedRight, false);
  assert.deepEqual(pair.lists.get("c"), separate.lists.get("c"));

  const three = place(cards, [b, { ...c, joinLeft: true }, a], 20);
  assert.deepEqual(three.listObstacles, [{ x: -293, y: -50, width: 794, height: 575 }]);
  assert.equal(three.lists.get("b").joinedRight, true);
  assert.equal(three.lists.get("b").joinedLeft, true);
  assert.equal(three.lists.get("a").width, 794 / 3);
  assert.equal(three.lists.get("c").x + three.lists.get("c").width, 501);
});

test("a missing or mismatched neighbor breaks just that boundary until a replacement fits", () => {
  const a = { listId: "a", row: -4, column: 0, rowSpan: 2, joinLeft: true };
  const c = { ...a, listId: "c", column: 2 };
  const d = { ...a, listId: "d", column: 3 };
  const gap = place([], [a, c, d]);
  assert.equal(gap.listObstacles.length, 2);
  assert.equal(gap.lists.get("c").joinedLeft, false);
  assert.equal(gap.lists.get("c").joinedRight, true);

  const occupied = place([card("card", -4, 1, 120)], [a, c, d]);
  assert.equal(occupied.lists.get("c").x, gap.lists.get("c").x);

  const b = { ...a, listId: "replacement", column: 1, joinLeft: false };
  const shifted = place([], [a, { ...b, row: -3 }, c, d]);
  assert.equal(shifted.lists.get("c").joinedLeft, false);
  const taller = place([], [a, { ...b, rowSpan: 3 }, c, d]);
  assert.equal(taller.lists.get("c").joinedLeft, false);

  const restored = place([], [a, b, c, d]);
  assert.equal(restored.lists.get("a").joinedRight, false);
  assert.equal(restored.lists.get("c").joinedLeft, true);
  assert.equal(restored.lists.get("c").joinedRight, true);
  assert.ok(Math.abs(restored.lists.get("c").width - 776 / 3) < 1e-10);
});

test("long runs divide the original extent without accumulating rounding error", () => {
  const items = Array.from({ length: 37 }, (_, column) => ({
    listId: String(column), column, row: 1, rowSpan: 2, joinLeft: true,
  }));
  const layout = place([], items);
  const span = 36 * 272 + 232;
  assert.deepEqual(layout.listObstacles, [{ x: -12, y: 160, width: span, height: 332 }]);

  let edge = -12;
  for (const frame of layout.lists.values()) {
    assert.equal(frame.x, edge);
    assert.ok(Math.abs(frame.width - span / 37) < 1e-10);
    edge += frame.width;
  }
  assert.equal(edge, span - 12);
});

test("facing outlines reserve space before routing and keep whole rows and columns aligned", () => {
  const items = [
    card("start", 0, -1, 120),
    { ...card("a", 0, 0, 120), boxId: "web" },
    { ...card("b", 0, 1, 120), boxId: "web" },
    { ...card("c", 0, 2, 120), boxId: "release" },
    { ...card("d", 1, 1, 120), boxId: "qa" },
    card("end", 1, 2, 120),
  ];
  const layers = ["web","release","qa"].map(boxId => ({ boxId }));

  const { boxes, frames } = place(items, [], 16, layers, [
    { sourceNodeId: "a", targetNodeId: "b" },
  ]);
  assert.equal(frames.get("web").x - boxes.get("start").x - 208, 40);
  assert.equal(boxes.get("b").x - boxes.get("a").x, 248);
  assert.equal(boxes.get("c").x, boxes.get("end").x);
  assert.equal(boxes.get("end").y, 212);
  const web = frames.get("web");
  assert.equal(frames.get("release").x - frames.get("qa").x - frames.get("qa").width, 40);
  assert.ok(frames.get("release").x - web.x - web.width >= 40);
  assert.equal(frames.get("qa").y - web.y - web.height, 40);
});

test("external wires to seven checks open only the parent grid", () => {
  const layers = [{ boxId: "weekly" }, { boxId: "checks", parentBoxId: "weekly" }];
  const checks = Array.from({ length: 7 }, (_, i) => ({
    ...card(String(i), -1, i - 3, 80 + i),
    boxId: "checks",
  }));
  const cards = [
    { ...card("request", -2, 0, 70), boxId: "weekly" },
    ...checks.toReversed(),
    { ...card("report", 0, 0, 90), boxId: "weekly" },
    card("neighbor", 1, -3, 120),
  ];
  const edges = checks.flatMap(({ issueId }) => [
    { sourceNodeId: "request", targetNodeId: issueId },
    { sourceNodeId: issueId, targetNodeId: "report" },
  ]);

  const open = place(cards, [], 20, layers, edges);
  const linked = place(cards, [], 20, layers, [
    ...edges,
    { sourceNodeId: "6", targetNodeId: "0" },
  ]);

  assert.deepEqual(open.origin, linked.origin);
  for (const layout of [open, linked]) {
    const group = layout.frames.get("checks");
    const request = layout.boxes.get("request");
    assert.equal(group.y - request.y - request.height, 40);
    assert.equal(layout.boxes.get("report").y - group.y - group.height, 40);

    const gap = layout === open ? 12 : 40;
    for (const { issueId, column } of checks) {
      const item = layout.boxes.get(issueId);
      assert.equal(item.x - layout.boxes.get("3").x, column * (208 + gap));
      assert.equal(item.y, group.y + 50);
    }
  }

  const inner = open.frames.get("checks");
  assert.equal(inner.width, 7 * 208 + 6 * 12 + 2 * 15);
  assert.equal(open.frames.get("weekly").width, inner.width + 2 * 15);
});

test("a column aligns its first card and keeps its own row heights", () => {
  const cards = [
    { ...card("bottom", 1, 0, 86), boxId: "resume" },
    { ...card("top", 0, 0, 133), boxId: "resume" },
    card("side", 0, 1, 200),
    card("below", 1, 1, 74),
  ];
  const { boxes, frames } = place(cards, [], 16, [{ boxId: "resume" }]);
  const top = boxes.get("top");
  const bottom = boxes.get("bottom");

  assert.equal(boxes.get("below").y, 240);
  assert.equal(top.y, boxes.get("side").y);
  assert.equal(bottom.y - top.y - top.height, 12);
  assert.equal(frames.get("resume").y, top.y - 40);
  assert.equal(frames.get("resume").height, 40 + 133 + 12 + 86 + 12);
});

test("a linked column starts at the shared content line beside a tall neighbor", () => {
  const cards = [
    { ...card("a", 0, 0, 60), boxId: "release" },
    { ...card("b", 1, 0, 80), boxId: "release" },
    card("side", 0, 1, 180),
    card("below", 1, 1, 200),
  ];
  const { boxes, origin } = place(cards, [], 16, [{ boxId: "release" }], [
    { sourceNodeId: "a", targetNodeId: "b" },
  ]);

  assert.equal(boxes.get("a").y, 0);
  assert.equal(boxes.get("b").y, 100);
  assert.equal(boxes.get("side").y, 0);
  assert.equal(boxes.get("below").y, 220);
  assert.deepEqual(origin, { x: 0, y: 0, width: 208, height: 60 });
});

test("each row takes its own tallest card and both axes share one gap", () => {
  const cards = [
    card("a", 0, 0, 60), card("b", 0, 1, 100),
    card("c", 1, 0, 90), card("d", 1, 1, 60),
  ].map((c) => ({ ...c, boxId: "grid" }));
  cards.push(card("side", 0, 3, 180), card("last", 1, 3, 280));

  for (const gap of [12, 40]) {
    const edges = gap === 12 ? [] : [{ sourceNodeId: "d", targetNodeId: "a" }];
    const { boxes } = place(cards.toReversed(), [], 16, [{ boxId: "grid" }], edges);
    const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => boxes.get(id));
    assert.equal(a.x, c.x);
    assert.equal(b.x, d.x);
    assert.equal(a.y, b.y);
    assert.equal(c.y, d.y);
    assert.equal(b.x - a.x - a.width, gap);
    assert.equal(d.y - b.y - b.height, gap);
    assert.equal(c.y - a.y - a.height, gap + 40);
    assert.equal(a.x + b.x + b.width, 208 + 208 + 40);
    assert.equal(a.y, boxes.get("side").y);
  }
});

test("a staircase preserves holes unless a foreign card or list uses one", () => {
  const cards = [
    card("a", 0, 1, 60), card("b", 0, 2, 60),
    card("c", 1, 0, 60), card("d", 1, 1, 60),
  ].map((c) => ({ ...c, boxId: "site" }));
  const layers = [{ boxId: "site" }];
  const { boxes } = place(cards, [], 16, layers);
  assert.equal(boxes.get("a").x, boxes.get("d").x);
  assert.equal(boxes.get("c").x, 28);
  assert.equal(boxes.get("b").x, 468);
  assert.equal(boxes.get("c").y - boxes.get("a").y, 72);

  const foreign = { ...card("other", 0, 0, 90), boxId: "other" };
  const list = { listId: "queue", row: -1, column: 0, rowSpan: 2 };
  for (const layout of [
    place([...cards, foreign], [], 16, [...layers, { boxId: "other" }]),
    place(cards, [list], 16, layers),
  ]) {
    assert.equal(layout.boxes.get("c").x, 0);
    assert.equal(layout.boxes.get("b").y, 0);
  }
});

test("two diagonals can share empty cells and keep their own columns", () => {
  const layers = [{ boxId: "up" }, { boxId: "down" }];
  const cards = [
    { ...card("a", -2, 100000, 60), boxId: "up" },
    { ...card("b", -1, 99999, 60), boxId: "up" },
    { ...card("c", -1, 100001, 60), boxId: "down" },
    { ...card("d", 0, 100000, 60), boxId: "down" },
  ];
  const { boxes } = place(cards, [], 16, layers);

  for (const [first, last] of [["a", "b"], ["c", "d"]]) {
    const a = boxes.get(first), b = boxes.get(last);
    assert.equal(a.x - b.x - b.width, 12);
    assert.equal(b.y - a.y - a.height, 12);
  }
  assert.deepEqual(place(cards.toReversed(), [], 16, layers).boxes, boxes);
});

test("only the four immediate neighbors make an external connection need room", () => {
  const cards = Array.from({ length: 9 }, (_, i) => ({
    ...card(String(i), Math.floor(i / 3) - 1, i % 3 - 1, 80),
    boxId: "docs",
  }));
  const incoming = { sourceNodeId: "outside", targetNodeId: "4" };
  const outgoing = { sourceNodeId: "4", targetNodeId: "outside" };
  const internal = { sourceNodeId: "0", targetNodeId: "8" };

  function gaps(edges, missing) {
    const members = cards.filter((c) => c.issueId !== missing);
    const { boxes } = place([...members, card("outside", 0, 3, 80)], [], 16, [{ boxId: "docs" }], edges);
    const a = boxes.get("6"), b = boxes.get("2");
    return [(b.x - a.x) / 2 - a.width, (a.y - b.y) / 2 - b.height];
  }

  assert.deepEqual(gaps([]), [12, 12]);
  assert.deepEqual(gaps([{ ...incoming, targetNodeId: "5" }]), [12, 12]);
  for (const edges of [[incoming], [outgoing], [internal], [internal, outgoing]])
    assert.deepEqual(gaps(edges), [40, 40]);
  assert.deepEqual(gaps([incoming], "0"), [40, 40]);
  for (const missing of ["1", "3", "5", "7"])
    assert.deepEqual(gaps([incoming], missing), [12, 12]);
});

test("only a skipped row or column prevents tightening around visible children", () => {
  const pair = ["a", "b"].map((id, i) => ({ ...card(id, 0, i, 70), boxId: "group" }));
  const group = { boxId: "group" };
  const child = { boxId: "empty", parentBoxId: "group" };
  const list = { listId: "queue", column: 3, row: 0, rowSpan: 2, parentBoxId: "group" };

  const single = place(pair.slice(0, 1), [], 16, [group]);
  assert.equal(single.boxes.get("a").x, 0);

  const hidden = place(pair, [], 16, [group, child], [{ sourceNodeId: "empty", targetNodeId: "a" }]);
  assert.deepEqual(hidden, place(pair, [], 16, [group]));
  assert.equal(hidden.boxes.get("b").x - hidden.boxes.get("a").x, 220);

  const corner = place([...pair, { ...pair[1], issueId: "c", row: 1 }], [], 16, [group]);
  assert.equal(corner.boxes.get("b").x - corner.boxes.get("a").x, 220);
  assert.equal(corner.boxes.get("c").x, corner.boxes.get("b").x);

  for (const layout of [
    place([...pair, { ...pair[1], issueId: "c", column: 3 }], [], 16, [group]),
    place([...pair, { ...pair[1], issueId: "c", row: 100000 }], [], 16, [group]),
    place(pair, [list], 16, [group]),
  ]) {
    assert.equal(layout.boxes.get("b").x - layout.boxes.get("a").x, 248);
  }
});

test("vertical spacing uses only the final list row and scales the frame padding", () => {
  const lists = [0, 2].map((row) => ({ listId: String(row), column: -1, row, rowSpan: 2, joinLeft: false }));
  const { listObstacles: [a, b] } = place([], lists, 20);
  assert.equal(b.y - a.y - a.height, 40);
  assert.equal(a.height, 345);
});

test("visible boxes count issues through lists without counting the list itself", () => {
  const boxes = [
    { boxId: "child", parentBoxId: "parent" },
    { boxId: "empty", parentBoxId: "parent" },
    { boxId: "parent" },
  ];
  const lists = [{ listId: "l", parentBoxId: "child", row: 0, column: 0, rowSpan: 2 }];

  const { counts, order } = boxLayers({ boxes, lists, issues: [] });
  assert.deepEqual(Object.fromEntries(counts), { child: 0, parent: 0 });

  const issues = [{ listId: "l" }, { boxId: "child" }, { boxId: "parent" }];
  assert.deepEqual(Object.fromEntries(boxLayers({ boxes, lists, issues }).counts), { child: 2, parent: 3 });

  const layout = place([], lists, 16, order);
  assert.equal(layout.frames.size, 2);
  assert.deepEqual(layout.frames.get("parent"), { x: -36, y: -120, width: 280, height: 408 });

  assert.equal(boxLayers({ boxes, lists: [], issues: [] }).counts.size, 0);
});

test("joined runs keep their seams and share one gap with a nested sibling", () => {
  const layers = ["root", "a", "b"].map((boxId) => ({ boxId, parentBoxId: boxId === "root" ? null : "root" }));
  const lists = [-2, -1, 0].map((column) => ({
    listId: String(column), row: 0, column, joinLeft: true, rowSpan: 2, parentBoxId: "a",
  }));
  const cards = [{ ...card("side", 0, 1, 218), boxId: "b" }, card("outside", 0, 2, 60)];

  const layout = place(cards, lists, 16, layers);
  const a = layout.frames.get("a"), b = layout.frames.get("b"), root = layout.frames.get("root");
  assert.equal(b.x - a.x - a.width, 12);
  assert.equal(root.x, a.x - 12);
  assert.equal(layout.boxes.get("outside").x - root.x - root.width, 40);
  assert.equal(layout.listObstacles.length, 1);
  assert.equal(layout.lists.get("0").x + layout.lists.get("0").width, a.x + a.width - 12);
});

test("a skipped row stays empty even above deep titles", () => {
  const layers = Array.from({ length: 9 }, (_, i) => ({ boxId: String(i), parentBoxId: i ? String(i - 1) : null }));
  const above = card("above", -2, 0, 57);
  const below = { ...card("below", 0, 0, 128), boxId: "8" };
  const far = card("far", 0, 100000, 196);

  const { frames, boxes } = place([above, below, far], [], 16, layers);
  assert.equal(frames.get("0").y - boxes.get("above").y - 57, 40 + 120 + 40);
  assert.equal(boxes.get("far").x, 24800000 + 9 * 12);
  assert.equal(frames.get("8").y, -40);
  assert.equal(frames.get("0").y, -360);
});

test("a deeper branch reserves title space only where it starts", () => {
  const layers = Array.from({ length: 9 }, (_, i) => ({
    boxId: String(i), parentBoxId: i ? String(i - 1) : null,
  }));
  const cards = [
    card("above", -1, 0, 90),
    { ...card("first", 0, 0, 120), boxId: "0" },
    { ...card("deep", 1, 1, 120), boxId: "8" },
  ];

  const { frames, boxes } = place(cards, [], 16, layers);
  assert.equal(frames.get("0").y - boxes.get("above").y - 90, 40);
  assert.equal(boxes.get("deep").y - boxes.get("first").y, 120 + 12 + 8 * 40);
  const first = boxes.get("first");
  assert.equal(frames.get("1").x - first.x - first.width, 12);
});

test("the board and a box align the same content, including nested titles and an empty list", () => {
  for (const unit of [16, 20]) {
    const layers = [
      { boxId: "one" }, { boxId: "two" }, { boxId: "inside", parentBoxId: "two" },
    ];
    const cards = [
      card("plain", 0, 0, 190),
      { ...card("a", 0, 2, 74), boxId: "one" },
      { ...card("b", 0, 3, 74), boxId: "inside" },
    ];
    const list = { listId: "q", column: 1, row: 0, rowSpan: 2 };
    const edge = { sourceNodeId: "plain", targetNodeId: "b" };
    const board = place(cards, [list], unit, layers);
    const wrapped = place(
      [{ ...cards[0], boxId: "all" }, ...cards.slice(1)],
      [{ ...list, parentBoxId: "all" }],
      unit,
      [{ boxId: "all" }, ...layers.map((b) => ({ parentBoxId: "all", ...b }))],
      [edge],
    );

    for (const layout of [board, wrapped]) {
      const y = layout.boxes.get("plain").y;
      const header = 2.5 * unit;
      assert.equal(layout.boxes.get("a").y, y);
      assert.equal(layout.boxes.get("b").y, y);
      assert.equal(layout.lists.get("q").y, y - header);
      assert.equal(layout.frames.get("one").y, y - header);
      assert.equal(layout.frames.get("two").y, y - 2 * header);
      assert.equal(layout.frames.get("one").x - layout.lists.get("q").x - layout.lists.get("q").width, 40);
    }
  }
});

test("a highlighted first card moves only the next row in its own box", () => {
  const cards = ["left", "right"].flatMap((boxId, column) => [
    { ...card(boxId, 0, column, 74), boxId: column ? "highlight" : boxId },
    { ...card(boxId + "Next", 1, column, 60), boxId },
  ]);
  const layers = [{ boxId: "left" }, { boxId: "right" }, { boxId: "highlight", parentBoxId: "right" }];
  const { boxes } = place(cards, [], 16, layers);
  assert.equal(boxes.get("left").y, boxes.get("right").y);
  assert.equal(boxes.get("rightNext").y - boxes.get("leftNext").y, 12);

  const sample = place([
    card("long", 0, 0, 190), { ...card("short", 0, 1, 74), boxId: "left" }, card("next", 1, 1, 60),
  ], [], 16, layers);
  assert.equal(sample.boxes.get("next").y - sample.frames.get("left").y, 230 + 40);
});

test("only the grid where a visible connection splits opens both gaps", () => {
  const cards = ["a", "b", "c"].map((id, i) => ({
    ...card(id, 0, i, 60), boxId: i < 2 ? "inner" : "outer",
  }));
  const layers = [{ boxId: "outer" }, { boxId: "inner", parentBoxId: "outer" }];
  const inside = { sourceNodeId: "a", targetNodeId: "b" };
  const across = { sourceNodeId: "b", targetNodeId: "c" };

  const gaps = (edges) => {
    const { boxes, frames } = place(cards, [], 20, layers, edges);
    const inner = frames.get("inner");
    return [boxes.get("b").x - boxes.get("a").x - 208, boxes.get("c").x - inner.x - inner.width];
  };
  assert.deepEqual(gaps([inside]), [40, 12]);
  assert.deepEqual(gaps([inside, across]), [40, 40]);
  assert.deepEqual(gaps([across]), [12, 40]);
  assert.deepEqual(gaps([{ ...across, sourceNodeId: "closed" }]), [12, 12]);
});

test("joined lists share the local gap and count a tall middle row exactly once", () => {
  const lists = [0, 1, 2].map((column) => ({
    listId: String(column), column, row: 0, rowSpan: 3, joinLeft: true, parentBoxId: "group",
  }));
  const seam = { sourceNodeId: "0", targetNodeId: "2" };
  const outside = card("outside", 1, 4, 350);
  for (const gap of [12, 40]) {
    for (const height of [80, 190]) {
      const cards = [{ ...card("same", 1, 3, height), boxId: "group" }, outside];
      const wire = { sourceNodeId: "1", targetNodeId: "same" };
      const edges = gap === 12 ? [seam] : [seam, wire];
      const layout = place(cards, lists, 16, [{ boxId: "group" }], edges);
      const [row] = layout.listObstacles;
      assert.deepEqual(layout.edges, gap === 12 ? [] : [wire]);
      assert.equal(row.height, 52 + 240 + Math.max(120, height) + gap * 2);
      assert.equal(row.width, 3 * 232 + gap * 2);
      assert.equal(layout.lists.get("1").x + layout.lists.get("1").width, layout.lists.get("2").x);
    }
  }
});

test("an external wire needs a corridor only when the full sides of its target are occupied", () => {
  const cards = [
    { ...card("above", -1, 1, 60), boxId: "group" },
    { ...card("below", 3, 1, 60), boxId: "group" },
    card("outside", 0, 3, 80),
  ];
  const lists = [0, 1, 2].map((column) => ({
    listId: String(column), column, row: 0, rowSpan: 3, joinLeft: true, parentBoxId: "group",
  }));

  function gap(right) {
    const layout = place(cards, [lists[0], lists[1], right], 16, [{ boxId: "group" }],
      [{ sourceNodeId: "1", targetNodeId: "outside" }]);
    const above = layout.boxes.get("above");
    return layout.lists.get("1").y - above.y - above.height;
  }
  assert.equal(gap(lists[2]), 40);
  assert.equal(gap({ ...lists[2], rowSpan: 2, joinLeft: false }), 12);
});

test("overlapping row spans consume only the shortfall in the last row, in either order", () => {
  const cards = [
    { ...card("a", 0, 0, 70), boxId: "first" }, { ...card("b", 1, 0, 230), boxId: "first" },
    { ...card("c", 1, 1, 60), boxId: "second" }, { ...card("d", 2, 1, 70), boxId: "second" },
    card("start", 0, 2, 100), card("end", 3, 2, 50),
  ];
  const layers = [{ boxId: "first" }, { boxId: "second" }];
  const layout = place(cards, [], 16, layers);
  assert.deepEqual(place(cards.toReversed(), [], 16, layers.toReversed()), layout);
  const first = layout.frames.get("first");
  const second = layout.frames.get("second");
  assert.equal(second.y - layout.boxes.get("start").y, 140);
  assert.equal(layout.boxes.get("end").y, first.y + first.height + 80);
  assert.ok(layout.boxes.get("end").y - second.y - second.height >= 40);
});

test("a tall card clears a second diagonal box that shares only an empty corner", () => {
  const cards = [
    { ...card("tall", 0, 1, 300), boxId: "upper" },
    { ...card("left", 1, 0, 60), boxId: "upper" },
    { ...card("right", 1, 2, 60), boxId: "lower" },
    { ...card("last", 2, 1, 60), boxId: "lower" },
  ];
  const layers = [{ boxId: "upper" }, { boxId: "lower" }];
  const { boxes, frames } = place(cards, [], 16, layers);
  assert.equal(frames.get("lower").y - boxes.get("tall").y - 300, 40);
  assert.equal(boxes.get("left").y - boxes.get("tall").y, 312);
  assert.equal(boxes.get("last").y - boxes.get("right").y, 72);
});
