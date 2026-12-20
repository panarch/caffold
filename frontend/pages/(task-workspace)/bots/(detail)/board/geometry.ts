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
  boxId?: string | null;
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
  const width = cards[0]?.width ?? 208;
  const side = unit * 0.75;
  const header = unit * 2.5;
  const heights = new Map<number, number>();
  const outlines: Span[] = [];
  const groups = new Map<string, Span>();

  for (const { row, column, height, boxId } of cards) {
    heights.set(row, Math.max(heights.get(row) ?? 0, height));
    outlines.push({
      left: column,
      right: column,
      top: row,
      bottom: row,
      framed: false,
    });
    if (!boxId) continue;

    const box = groups.get(boxId);
    if (box) {
      box.left = Math.min(box.left, column);
      box.right = Math.max(box.right, column);
      box.top = Math.min(box.top, row);
      box.bottom = Math.max(box.bottom, row);
    } else {
      groups.set(boxId, {
        left: column,
        right: column,
        top: row,
        bottom: row,
        framed: true,
      });
    }
  }
  outlines.push(...groups.values());

  // Menu order is independent of the physical grid.
  const ordered = lists.toSorted(
    (a, b) => a.row - b.row || a.rowSpan - b.rowSpan || a.column - b.column,
  );
  const runs: ListCell[][] = [];
  for (const list of ordered) {
    const run = runs.at(-1);
    if (run && joins(run[run.length - 1], list)) run.push(list);
    else runs.push([list]);
  }
  // Compute the same outside bounds with or without bonding. A joined
  // run shares the intervening space, leaving no gap at its seams.
  for (const { row, column, rowSpan } of lists) {
    outlines.push({
      left: column,
      right: column,
      top: row,
      bottom: row + rowSpan - 1,
      framed: true,
    });
  }

  // Lists reserve at least the empty row height even beside short cards.
  for (const [row, height] of heights) {
    if (
      height < 120 &&
      lists.some((l) => l.row <= row && l.row + l.rowSpan > row)
    )
      heights.set(row, 120);
  }

  const horizontal = gaps(
    outlines,
    "left",
    "right",
    "top",
    "bottom",
    side,
    side,
  );
  const vertical = gaps(
    outlines,
    "top",
    "bottom",
    "left",
    "right",
    side,
    header,
  );
  const columns = positions(width, horizontal);
  const rows = positions(120, vertical, heights);
  const boxes = new Map<string, Box>();
  for (const c of cards) {
    boxes.set(c.issueId, {
      x: columns(c.column),
      y: rows(c.row),
      width: c.width,
      height: c.height,
    });
  }

  const occupied = cards.find((c) => c.row === 0 && c.column === 0);
  const origin = { x: 0, y: 0, width, height: occupied?.height ?? 120 };

  const listsById = new Map<string, ListFrame>();
  const listObstacles: Box[] = [];
  const listRuns = new Map<string, Box>();
  for (const run of runs) {
    const { row, column, rowSpan } = run[0];
    const start = rows(row);
    const last = row + rowSpan - 1;
    const x = columns(column) - side;
    const y = start - header;
    const span = columns(column + run.length - 1) + width + side - x;
    const height = rows(last) + (heights.get(last) ?? 120) + side - y;
    const obstacle = { x, y, width: span, height };
    listObstacles.push(obstacle);

    // Share the gaps without moving either outside edge or rounding each panel.
    let left = x;
    for (const [i, list] of run.entries()) {
      const right = x + (span * (i + 1)) / run.length;
      listRuns.set(list.listId, obstacle);
      listsById.set(list.listId, {
        x: left,
        y,
        width: right - left,
        height,
        joinedLeft: i > 0,
        joinedRight: i + 1 < run.length,
      });
      left = right;
    }
  }

  return { boxes, origin, lists: listsById, listObstacles, listRuns };
}

const clearance = 40;
type Side = "left" | "right" | "top" | "bottom";
type Span = Record<Side, number> & { framed: boolean };

// Only facing outlines need extra space. Track the largest overhang at
// each boundary, including a box whose edge extends beyond its last card.
function gaps(
  spans: Span[],
  start: Side,
  end: Side,
  low: Side,
  high: Side,
  after: number,
  before: number,
) {
  const starts = new Map<number, Span[]>();
  for (const span of spans) {
    const at = span[start];
    const group = starts.get(at);
    if (group) group.push(span);
    else starts.set(at, [span]);
  }
  const extra = new Map<number, number>();
  for (const a of spans) {
    const boundary = a[end] + 1;
    for (const b of starts.get(boundary) ?? []) {
      if (a[high] < b[low] || a[low] > b[high]) continue;
      const needed = (a.framed ? after : 0) + (b.framed ? before : 0);
      if (needed > (extra.get(boundary) ?? 0)) extra.set(boundary, needed);
    }
  }
  return extra;
}

// Empty ranges cost one multiplication. Only measured sizes and frame
// margins change the pitch, and corrections are relative to cell zero.
function positions(
  size: number,
  extra: Map<number, number>,
  measured = new Map<number, number>(),
) {
  for (const [index, value] of measured)
    extra.set(index + 1, (extra.get(index + 1) ?? 0) + value - size);

  const keys = [...extra.keys()].sort((a, b) => a - b);
  const offsets = [0];
  for (const key of keys)
    offsets.push(offsets[offsets.length - 1] + (extra.get(key) ?? 0));

  function adjustment(index: number) {
    let lo = 0,
      hi = keys.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (keys[mid] <= index) lo = mid + 1;
      else hi = mid;
    }
    return offsets[lo];
  }

  const origin = adjustment(0);
  return (index: number) =>
    index * (size + clearance) + adjustment(index) - origin;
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
