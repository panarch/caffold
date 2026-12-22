import assert from "node:assert/strict";
import test from "node:test";

import {
  allocateScrollSurfaceCodes,
  orderScrollSurfaces,
  sameActiveScrollBinding,
  sameScrollSelectionSnapshot,
  scrollCommandDelta,
  visibleScrollSurfaceRect,
} from "./model.js";

test("allocates same-width prefix-free Scroll codes in ASDF order", () => {
  const surfaces = Array.from({ length: 28 }, (_, index) => ({
    id: `surface-${index}`,
  }));
  const allocated = allocateScrollSurfaceCodes(surfaces);
  assert.equal(allocated[0].code, "AA");
  assert.equal(allocated[1].code, "AS");
  assert.equal(new Set(allocated.map(({ code }) => code)).size, 28);
  assert.ok(allocated.every(({ code }) => code.length === 2));
  assert.throws(
    () => allocateScrollSurfaceCodes([{ id: "same" }, { id: "same" }]),
    /Duplicate or empty/,
  );
});

test("uses direct viewport and clip intersection in visual reading order", () => {
  const visible = visibleScrollSurfaceRect(
    rect(0, 0, 100, 100),
    [rect(25, 25, 80, 90)],
    rect(10, 10, 70, 70),
  );
  assert.deepEqual(visible, rect(25, 25, 70, 70));

  assert.deepEqual(
    orderScrollSurfaces([
      { id: "right", visibleRect: rect(50, 10, 60, 20) },
      { id: "lower", visibleRect: rect(0, 30, 10, 40) },
      { id: "left", visibleRect: rect(10, 10, 20, 20) },
    ]).map(({ id }) => id),
    ["left", "right", "lower"],
  );
});

test("moves by one tenth or half of the selected scrollport", () => {
  const input = { clientHeight: 100 };
  assert.deepEqual(scrollCommandDelta({ ...input, command: "J" }), { axis: "vertical", delta: 10 });
  assert.deepEqual(scrollCommandDelta({ ...input, command: "K" }), { axis: "vertical", delta: -10 });
  assert.deepEqual(scrollCommandDelta({ ...input, command: "D" }), { axis: "vertical", delta: 50 });
  assert.deepEqual(scrollCommandDelta({ ...input, command: "U" }), { axis: "vertical", delta: -50 });
  assert.equal(scrollCommandDelta({ ...input, command: "X" }), null);
  assert.deepEqual(scrollCommandDelta({ clientHeight: 2, command: "J" }), { axis: "vertical", delta: 1 });
});

test("moves horizontally by one tenth with at least one pixel", () => {
  const input = { availableAxes: ["horizontal"], clientWidth: 100 };
  assert.deepEqual(scrollCommandDelta({ ...input, command: "H" }), { axis: "horizontal", delta: -10 });
  assert.deepEqual(scrollCommandDelta({ ...input, command: "L" }), { axis: "horizontal", delta: 10 });
  assert.deepEqual(scrollCommandDelta({ ...input, clientWidth: 2, command: "L" }), { axis: "horizontal", delta: 1 });
  assert.equal(scrollCommandDelta({ ...input, command: "J" }), null);
});

test("freezes selector geometry and active element identity while allowing labels", () => {
  const root = {};
  const presentation = {};
  const scrollport = {};
  const clip = {};
  const context = { id: "workspace", kind: "workspace", root, presentation };
  const surface = {
    id: "task-list",
    code: "A",
    label: "Before",
    scrollport,
    axes: ["vertical", "horizontal"],
    availableAxes: ["vertical"],
    clipRoots: [clip],
    visibleRect: rect(0, 0, 100, 100),
  };
  const snapshot = {
    context,
    contextRect: rect(0, 0, 100, 100),
    viewport: viewport(),
    surfaces: [surface],
  };

  assert.equal(sameScrollSelectionSnapshot(snapshot, {
    context,
    contextRect: rect(0, 0, 100, 100),
    viewport: viewport(),
    surfaces: [{ ...surface, label: "After" }],
  }), true);
  assert.equal(sameScrollSelectionSnapshot(snapshot, {
    context,
    contextRect: rect(0, 0, 100, 100),
    viewport: viewport(),
    surfaces: [{ ...surface, scrollport: {} }],
  }), false);
  assert.equal(sameScrollSelectionSnapshot(snapshot, {
    context,
    contextRect: rect(0, 0, 100, 100),
    viewport: viewport(),
    surfaces: [{ ...surface, availableAxes: ["horizontal"] }],
  }), false);
  assert.equal(sameScrollSelectionSnapshot(snapshot, {
    context: { ...context, presentation: {} },
    contextRect: rect(0, 0, 100, 100),
    viewport: viewport(),
    surfaces: [{ ...surface }],
  }), false);
  assert.equal(sameScrollSelectionSnapshot(snapshot, {
    context,
    contextRect: rect(0, 0, 90, 100),
    viewport: viewport(),
    surfaces: [{ ...surface }],
  }), false);

  assert.equal(sameActiveScrollBinding(
    { ...surface, context, viewport: viewport() },
    { ...surface, label: "After", context, viewport: viewport() },
  ), true);
  assert.equal(sameActiveScrollBinding(
    { ...surface, context, viewport: viewport() },
    {
      ...surface,
      visibleRect: rect(10, 10, 90, 90),
      context,
      viewport: viewport(),
    },
  ), true);
  assert.equal(sameActiveScrollBinding(
    { ...surface, context, viewport: viewport() },
    {
      ...surface,
      context,
      viewport: { ...viewport(), scale: 1.25 },
    },
  ), false);
  assert.equal(sameActiveScrollBinding(
    { ...surface, context, viewport: viewport() },
    {
      ...surface,
      availableAxes: ["vertical", "horizontal"],
      context,
      viewport: viewport(),
    },
  ), false);
});

function rect(left, top, right, bottom) {
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function viewport() {
  return {
    rect: rect(0, 0, 100, 100),
    scale: 1,
    devicePixelRatio: 2,
  };
}
