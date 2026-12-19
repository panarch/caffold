import type { BoardList } from "#app/api.js";

// All dimensions here are unscaled CSS pixels. Empty rows take space but
// never allocate nodes, even for negative or widely separated coordinates.
export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Box extends Point, Size {}
export interface Cell extends Size {
  issueId: string;
  row: number;
  column: number;
}

export interface View extends Point {
  zoom: number;
}

export type BoardTarget = {
  kind: "issue" | "box" | "list";
  id: string;
  locateOnly?: boolean;
};

export type ViewPreset = "origin" | "fit";

type ListCell = Pick<
  BoardList,
  "listId" | "row" | "column" | "rowSpan" | "joinLeft"
>;

export interface ListFrame extends Box {
  joinedLeft: boolean;
  joinedRight: boolean;
}

export function place(cards: Cell[], lists: ListCell[] = [], unit = 16) {
  const heights = new Map<number, number>();
  const width = cards[0]?.width ?? 208;
  const pitch = width + 128;
  for (const { row, height } of cards) {
    heights.set(row, Math.max(heights.get(row) ?? 0, height));
  }

  for (const { row, rowSpan } of lists) {
    if (!heights.has(row)) heights.set(row, 120);
    if (!heights.has(row + rowSpan)) heights.set(row + rowSpan, 120);
  }
  if (!heights.has(0)) heights.set(0, 120);

  const rows = Array.from(heights.keys()).sort((a, b) => a - b);
  const top = new Map<number, number>();
  let adjustment = 0;
  for (const row of rows) {
    top.set(row, row * 192 + adjustment);
    // Only rows with cards can be shorter than the default. A list
    // spanning a large gap never needs to materialize the intervening rows.
    const height = heights.get(row) ?? 120;
    const covered =
      height < 120 &&
      lists.some((l) => l.row <= row && l.row + l.rowSpan > row);
    adjustment += covered ? 0 : height - 120;
  }

  const offset = top.get(0) ?? 0;
  const boxes = new Map<string, Box>();
  for (const c of cards) {
    boxes.set(c.issueId, {
      x: c.column * pitch,
      y: (top.get(c.row) ?? 0) - offset,
      width: c.width,
      height: c.height,
    });
  }

  const occupied = cards.find((c) => c.row === 0 && c.column === 0);
  const origin = { x: 0, y: 0, width, height: occupied?.height ?? 120 };

  const listsById = new Map<string, ListFrame>();
  const listObstacles: Box[] = [];
  const side = unit * 0.75;
  // Menu order is independent of the physical grid.
  const ordered = lists.toSorted(
    (a, b) => a.row - b.row || a.rowSpan - b.rowSpan || a.column - b.column,
  );

  for (let first = 0; first < ordered.length; ) {
    const { row, column, rowSpan } = ordered[first];
    let end = first + 1;
    while (end < ordered.length && joins(ordered[end - 1], ordered[end])) end++;

    const count = end - first;
    const start = top.get(row) ?? 0;
    const x = column * pitch - side;
    const y = start - offset - unit * 2.5;
    const span = (count - 1) * pitch + width + side * 2;
    const height =
      (top.get(row + rowSpan) ?? 0) - start - 72 + side + unit * 2.5;
    listObstacles.push({ x, y, width: span, height });

    // Share the gaps without moving either outside edge or rounding each panel.
    let left = x;
    for (let i = first; i < end; i++) {
      const right = x + (span * (i + 1 - first)) / count;
      listsById.set(ordered[i].listId, {
        x: left,
        y,
        width: right - left,
        height,
        joinedLeft: i > first,
        joinedRight: i + 1 < end,
      });
      left = right;
    }
    first = end;
  }

  return { boxes, origin, lists: listsById, listObstacles };
}

function joins(left: ListCell, right: ListCell) {
  return (
    right.joinLeft &&
    right.column === left.column + 1 &&
    right.row === left.row &&
    right.rowSpan === left.rowSpan
  );
}

export function center(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export function bounds(origin: Box, boxes: Iterable<Box>): Box {
  let left = origin.x,
    top = origin.y,
    right = left + origin.width,
    bottom = top + origin.height;
  for (const b of boxes) {
    left = Math.min(left, b.x);
    top = Math.min(top, b.y);
    right = Math.max(right, b.x + b.width);
    bottom = Math.max(bottom, b.y + b.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// Only occupied member rectangles count. The origin and intervening cards
// can be arbitrarily far from the first member.
export function boxFrames(
  issues: readonly { issueId: string; boxId: string | null }[],
  cards: ReadonlyMap<string, Box>,
  unit: number,
) {
  const frames = new Map<string, Box>();
  for (const { issueId, boxId } of issues) {
    if (!boxId) continue;
    const card = cards.get(issueId);
    if (!card) continue;
    const previous = frames.get(boxId);
    frames.set(boxId, previous ? bounds(previous, [card]) : card);
  }
  const side = unit * 0.75;
  const top = unit * 2.5;
  for (const [id, b] of frames)
    frames.set(id, {
      x: b.x - side,
      y: b.y - top,
      width: b.width + 2 * side,
      height: b.height + top + side,
    });
  return frames;
}

// A title sits on its frame's top edge at the reading start. Like its tab, a
// long one stops 0.75rem (--interface-space-6) before the frame's other end.
export function boxTitles(
  frames: ReadonlyMap<string, Box>,
  sizes: ReadonlyMap<string, Size>,
  rtl: boolean,
  unit: number,
) {
  const titles = new Map<string, Box>();
  for (const [id, frame] of frames) {
    const size = sizes.get(id);
    if (!size) continue;
    const width = Math.min(size.width, frame.width - unit * 0.75);
    titles.set(id, {
      x: rtl ? frame.x + frame.width - width : frame.x,
      y: frame.y,
      width,
      height: size.height,
    });
  }
  return titles;
}

export function fit(box: Box, viewport: Size): View {
  return {
    ...center(box),
    zoom: Math.min(
      1,
      Math.max(1, viewport.width - 48) / box.width,
      Math.max(1, viewport.height - 48) / box.height,
    ),
  };
}

// Offsets from the viewport center are in screen pixels. The board point
// under the initial offset follows the fingers even as their midpoint moves.
export function pinchView(
  start: View,
  from: Point,
  to: Point,
  ratio: number,
  fitZoom: number,
): View {
  // A large board can fit below the slider minimum. A restored view can
  // be smaller still after a resize, so the first movement must not jump.
  const minimum = Math.min(0.1, fitZoom, start.zoom);
  const zoom = Math.min(4, Math.max(minimum, start.zoom * ratio));
  return {
    x: start.x + from.x / start.zoom - to.x / zoom,
    y: start.y + from.y / start.zoom - to.y / zoom,
    zoom,
  };
}

// A native scroll offset rounds to the nearest CSS pixel. Compare centers
// on screen so the same rounding applies above and below 100%.
export function selectedPreset(
  view: View,
  origin: Box,
  fitted: View,
): ViewPreset | "" {
  const centered = (point: Point) =>
    Math.abs(view.x - point.x) * view.zoom <= 0.5 &&
    Math.abs(view.y - point.y) * view.zoom <= 0.5;

  if (view.zoom === fitted.zoom && centered(fitted)) return "fit";
  return centered(center(origin)) ? "origin" : "";
}

export function savedView(bot: string): View | null {
  try {
    const v = JSON.parse(localStorage.getItem(key(bot)) ?? "null");
    if (
      v &&
      Number.isFinite(v.x) &&
      Number.isFinite(v.y) &&
      Number.isFinite(v.zoom) &&
      v.zoom > 0 &&
      v.zoom <= 4
    )
      return { x: v.x, y: v.y, zoom: v.zoom };
  } catch {
    /* Storage is optional. */
  }
  return null;
}

export function saveView(bot: string, v: View) {
  try {
    localStorage.setItem(key(bot), JSON.stringify(v));
  } catch {
    /* Keep this view in memory. */
  }
}

function key(bot: string) {
  return `caffold:bot-board:${bot}`;
}

const zoomSteps = [10, 25, 33, 50, 67, 75, 90, 100, 125, 150, 200, 300, 400];

export function step(zoom: number, up: boolean) {
  const pct = Math.round(zoom * 10000) / 100;
  return (
    (up
      ? (zoomSteps.find((v) => v > pct) ?? 400)
      : (zoomSteps.findLast((v) => v < pct) ?? 10)) / 100
  );
}

// Like the file viewer, each half of the slider changes by ratio, meeting
// at 100%. Fitting a large board may put the actual zoom below the range.
export function sliderPosition(zoom: number) {
  const scale = Math.min(4, Math.max(0.1, zoom));
  const ratio = scale < 1 ? Math.log10(scale) : Math.log(scale) / Math.log(4);
  return Math.round(500 * (1 + ratio));
}

export function sliderZoom(position: number) {
  const ratio = position / 500 - 1;
  return ratio < 0 ? 10 ** ratio : 4 ** ratio;
}
