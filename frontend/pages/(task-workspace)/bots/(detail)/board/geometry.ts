import type { BoardBox, BoardList, BotBoard } from "#app/api.js";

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
  "listId" | "parentBoxId" | "row" | "column" | "rowSpan" | "joinLeft"
>;

export interface ListFrame extends Box {
  joinedLeft: boolean;
  joinedRight: boolean;
}

// Paint parents first. In the reverse order a child can contribute its
// contents to its parent exactly once, independent of the menu order.
export function boxLayers({ boxes, lists, issues }: BotBoard) {
  const order: BoardBox[] = [];
  const children = new Map<string, BoardBox[]>();
  for (const box of boxes) {
    const parent = box.parentBoxId;
    if (!parent) order.push(box);
    else {
      const siblings = children.get(parent);
      if (siblings) siblings.push(box);
      else children.set(parent, [box]);
    }
  }
  for (const box of order) {
    for (const child of children.get(box.boxId) ?? []) order.push(child);
  }

  // A missing count means no visible contents. Even an empty list has a frame.
  const counts = new Map<string, number>();
  const listParents = new Map<string, string>();
  for (const { listId, parentBoxId } of lists) {
    if (!parentBoxId) continue;
    listParents.set(listId, parentBoxId);
    counts.set(parentBoxId, 0);
  }
  for (const issue of issues) {
    const parent = issue.listId ? listParents.get(issue.listId) : issue.boxId;
    if (parent) counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const { boxId, parentBoxId } = order[i];
    const count = counts.get(boxId);
    if (parentBoxId && count !== undefined)
      counts.set(parentBoxId, (counts.get(parentBoxId) ?? 0) + count);
  }
  return { order, counts };
}

export function place(
  cards: Cell[],
  lists: ListCell[] = [],
  unit = 16,
  layers: readonly BoardBox[] = [],
  edges: BotBoard["edges"] = [],
) {
  const width = cards[0]?.width ?? 208;
  const side = unit * 0.75;
  const header = unit * 2.5;
  const heights = new Map<number, number>();
  for (const { row, height } of cards)
    heights.set(row, Math.max(heights.get(row) ?? 0, height));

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

  // Lists reserve at least the empty row height even beside short cards.
  for (const [row, height] of heights) {
    if (
      height < 120 &&
      lists.some((l) => l.row <= row && l.row + l.rowSpan > row)
    )
      heights.set(row, 120);
  }

  const { horizontal, vertical } = gridGaps(
    cards,
    lists,
    layers,
    heights,
    width,
    unit,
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

  // Keep the occupied cells and all other rows and columns on the original grid.
  compactIssues(cards, boxes, lists, layers, edges);
  const frames = boxFrames(cards, boxes, unit, lists, listRuns, layers);
  return { boxes, origin, lists: listsById, listObstacles, listRuns, frames };
}

const issueGap = 12;

type GridCard = Pick<Cell, "issueId" | "row" | "column"> & { rect: Box };

function compactIssues(
  cards: Cell[],
  boxes: ReadonlyMap<string, Box>,
  lists: ListCell[],
  layers: readonly BoardBox[],
  edges: BotBoard["edges"],
) {
  const groups = new Map<string, GridCard[]>();
  const parents = new Map<string, string>();

  for (const { issueId, boxId, row, column } of cards) {
    if (!boxId) continue;
    const rect = boxes.get(issueId);
    if (!rect) continue;

    parents.set(issueId, boxId);
    const group = groups.get(boxId);
    const member = { issueId, row, column, rect };
    if (group) group.push(member);
    else groups.set(boxId, [member]);
  }

  // Even an empty list or a hidden child box rules out its direct parent.
  for (const { parentBoxId } of lists)
    if (parentBoxId) groups.delete(parentBoxId);
  for (const { parentBoxId } of layers)
    if (parentBoxId) groups.delete(parentBoxId);

  const boxesWithInternalEdges = new Set<string>();
  const connectedNodes = new Set<string>();
  for (const { sourceNodeId, targetNodeId } of edges) {
    const parent = parents.get(sourceNodeId);
    if (parent && parent === parents.get(targetNodeId))
      boxesWithInternalEdges.add(parent);
    connectedNodes.add(sourceNodeId);
    connectedNodes.add(targetNodeId);
  }

  for (const [id, group] of groups) {
    if (group.length < 2) continue;
    const grid = issueGrid(id, group, cards, lists);
    if (!grid) continue;

    // Even an external wire needs space between cards to reach an enclosed one.
    const needsWireSpace =
      boxesWithInternalEdges.has(id) ||
      group.some(
        ({ issueId, row, column }) =>
          connectedNodes.has(issueId) &&
          grid.rows.get(row - 1)?.cards.has(column) &&
          grid.rows.get(row + 1)?.cards.has(column) &&
          grid.rows.get(row)?.cards.has(column - 1) &&
          grid.rows.get(row)?.cards.has(column + 1),
      );
    arrangeGrid(
      grid,
      group[0].rect.width,
      needsWireSpace ? clearance : issueGap,
    );
  }
}

interface IssueGrid {
  area: Box;
  left: number;
  columns: number;
  rows: Map<number, { height: number; cards: Map<number, Box> }>;
}

function issueGrid(
  id: string,
  group: GridCard[],
  cards: Cell[],
  lists: ListCell[],
): IssueGrid | null {
  const rows: IssueGrid["rows"] = new Map();
  const columns = new Set<number>();
  let top = group[0].row,
    bottom = top;
  let left = group[0].column,
    right = left;

  for (const { row, column, rect } of group) {
    top = Math.min(top, row);
    bottom = Math.max(bottom, row);
    left = Math.min(left, column);
    right = Math.max(right, column);
    columns.add(column);

    let line = rows.get(row);
    if (!line) {
      line = { height: 0, cards: new Map() };
      rows.set(row, line);
    }
    line.height = Math.max(line.height, rect.height);
    line.cards.set(column, rect);
  }

  // Preserve a skipped row or column. A hole in a staircase is fine unless
  // another card or part of a list occupies it.
  if (rows.size !== bottom - top + 1 || columns.size !== right - left + 1)
    return null;

  if (group.length < rows.size * columns.size) {
    for (const { boxId, row, column } of cards)
      if (boxId !== id && rows.has(row) && columns.has(column)) return null;
    for (const { row, column, rowSpan } of lists)
      if (columns.has(column) && row <= bottom && row + rowSpan > top)
        return null;
  }

  const area = bounds(
    group[0].rect,
    group.map((m) => m.rect),
  );
  return { area, left, columns: columns.size, rows };
}

function arrangeGrid(
  { area, left, columns, rows }: IssueGrid,
  cardWidth: number,
  gap: number,
) {
  // Center on the original cards, excluding frame margins and unused
  // height below the last row. Short rows share the same column offsets.
  const width = columns * cardWidth + (columns - 1) * gap;
  let height = (rows.size - 1) * gap;
  for (const row of rows.values()) height += row.height;

  const x = area.x + (area.width - width) / 2;
  let y = area.y + (area.height - height) / 2;
  for (const [, row] of [...rows].sort(([a], [b]) => a - b)) {
    for (const [column, rect] of row.cards) {
      rect.x = x + (column - left) * (cardWidth + gap);
      rect.y = y;
    }
    y += row.height + gap;
  }
}

const clearance = 40;
type Side = "left" | "right" | "top" | "bottom";
type Edges = Record<Side, number>;
type Span = Edges & { outer: Edges };

// Grid indices tell us which frames face each other. For spacing use their
// pixel edges: a deep stack of titles can reach above an earlier row.
function gridGaps(
  cards: Cell[],
  lists: ListCell[],
  layers: readonly BoardBox[],
  heights: Map<number, number>,
  width: number,
  unit: number,
) {
  const x = positions(width, new Map());
  const y = positions(120, new Map(), heights);
  const side = unit * 0.75;
  const header = unit * 2.5;
  const spans: Span[] = [];
  const groups = new Map<string, Span>();

  function add(span: Span, parent?: string | null) {
    spans.push(span);
    if (!parent) return;
    const group = groups.get(parent);
    if (!group) {
      groups.set(parent, { ...span, outer: { ...span.outer } });
      return;
    }
    for (const edge of ["left", "right", "top", "bottom"] as const) {
      const extent = edge === "left" || edge === "top" ? Math.min : Math.max;
      group[edge] = extent(group[edge], span[edge]);
      group.outer[edge] = extent(group.outer[edge], span.outer[edge]);
    }
  }

  function cell(column: number, row: number, last: number): Span {
    return {
      left: column,
      right: column,
      top: row,
      bottom: last,
      outer: {
        left: x(column),
        right: x(column) + width,
        top: y(row),
        bottom: y(last) + (heights.get(last) ?? 120),
      },
    };
  }

  function framed(span: Span) {
    span.outer.left -= side;
    span.outer.right += side;
    span.outer.top -= header;
    span.outer.bottom += side;
    return span;
  }

  for (const { row, column, boxId } of cards)
    add(cell(column, row, row), boxId);

  // Keep the same outer width when lists join or separate.
  for (const { row, column, rowSpan, parentBoxId } of lists)
    add(framed(cell(column, row, row + rowSpan - 1)), parentBoxId);

  for (let i = layers.length - 1; i >= 0; i--) {
    const { boxId, parentBoxId } = layers[i];
    const span = groups.get(boxId);
    if (span) add(framed(span), parentBoxId);
  }

  return {
    horizontal: gaps(spans, "left", "right", x, faceAcrossColumns),
    vertical: gaps(
      spans,
      "top",
      "bottom",
      y,
      (a, b) => a.right >= b.left && a.left <= b.right,
    ),
  };
}

// A stack can reach diagonally into another column. Clear that collision
// on the horizontal axis alone, keeping the two rows at their usual pitch.
function faceAcrossColumns(a: Span, b: Span) {
  if (a.bottom >= b.top && a.top <= b.bottom) return true;
  return (
    a.outer.right > b.outer.left &&
    a.outer.bottom > b.outer.top &&
    a.outer.top < b.outer.bottom
  );
}

// Sweep occupied boundaries only. A stack of titles can reach across an
// empty row. Charge only the shortfall after any preceding gaps.
function gaps(
  spans: Span[],
  start: Side,
  end: Side,
  at: (index: number) => number,
  face: (a: Span, b: Span) => boolean,
) {
  const starts = new Map<number, Span[]>();
  const ends = new Map<number, Span[]>();
  let reach = 0;
  for (const span of spans) {
    const first = starts.get(span[start]);
    if (first) first.push(span);
    else starts.set(span[start], [span]);
    const last = ends.get(span[end]);
    if (last) last.push(span);
    else ends.set(span[end], [span]);
    reach = Math.max(reach, at(span[start]) - span.outer[start]);
  }

  const extra = new Map<number, number>();
  const indices = new Set([...starts.keys(), ...ends.keys()]);
  let shift = 0;
  let facing: { span: Span; limit: number }[] = [];
  for (const index of [...indices].sort((a, b) => a - b)) {
    const offset = at(index) + shift;
    facing = facing.filter(({ limit }) => limit + reach > offset);
    const previous = shift;
    for (const next of starts.get(index) ?? []) {
      for (const { span, limit } of facing) {
        if (!face(span, next)) continue;
        shift = Math.max(shift, limit - next.outer[start]);
      }
    }
    if (shift > previous) extra.set(index, shift - previous);
    for (const span of ends.get(index) ?? [])
      facing.push({ span, limit: span.outer[end] + shift + clearance });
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

// Union actual measured rectangles from inside out. Joined lists all
// have the same parent, so their undivided outside frame is sufficient.
export function boxFrames(
  issues: readonly Pick<Cell, "issueId" | "boxId">[],
  cards: ReadonlyMap<string, Box>,
  unit: number,
  lists: ListCell[],
  runs: ReadonlyMap<string, Box>,
  layers: readonly BoardBox[],
) {
  const frames = new Map<string, Box>();
  function include(parent: string | null | undefined, rect?: Box) {
    if (!parent || !rect) return;
    const previous = frames.get(parent);
    frames.set(parent, previous ? bounds(previous, [rect]) : rect);
  }

  for (const { issueId, boxId } of issues) include(boxId, cards.get(issueId));
  for (const { listId, parentBoxId } of lists)
    include(parentBoxId, runs.get(listId));

  const side = unit * 0.75;
  const top = unit * 2.5;
  for (let i = layers.length - 1; i >= 0; i--) {
    const { boxId, parentBoxId } = layers[i];
    const b = frames.get(boxId);
    if (!b) continue;
    const frame = {
      x: b.x - side,
      y: b.y - top,
      width: b.width + 2 * side,
      height: b.height + top + side,
    };
    frames.set(boxId, frame);
    include(parentBoxId, frame);
  }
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

export function savedView(workspaceId: string): View | null {
  try {
    const v = JSON.parse(localStorage.getItem(key(workspaceId)) ?? "null");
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

export function saveView(workspaceId: string, v: View) {
  try {
    localStorage.setItem(key(workspaceId), JSON.stringify(v));
  } catch {
    /* Keep this view in memory. */
  }
}

function key(workspaceId: string) {
  return `caffold:bot-board:${workspaceId}`;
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
