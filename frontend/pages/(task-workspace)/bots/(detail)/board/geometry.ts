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
  const metrics = { width, side: unit * 0.75, header: unit * 2.5 };
  const occupied = cards.find((c) => c.row === 0 && c.column === 0);
  const origin = { x: 0, y: 0, width, height: occupied?.height ?? 120 };

  const { children, parents, leaves } = gridItems(
    cards,
    lists,
    layers,
    metrics,
  );
  const runs = listGroups(lists);
  const wires = visibleEdges(edges, runs, parents);
  const { internal, external } = wireSpace(wires, parents);

  // Measure children before their parent. Only a box whose empty cells
  // contain actual foreign content shares tracks with its surroundings.
  for (let i = layers.length - 1; i >= 0; i--) {
    const { boxId, parentBoxId } = layers[i];
    const members = children(boxId);
    if (!members.length) continue;
    const area = footprint(members);

    if (sharesCells(area, leaves)) {
      for (const node of members) {
        node.inset++;
        children(parentBoxId).push(node);
      }
      continue;
    }

    const wide =
      internal.has(boxId) ||
      !covers(members, "column", "right", area.column, area.right) ||
      !covers(members, "row", "last", area.row, area.last) ||
      members.some(
        (n) => n.inset > 0 || (external.has(n.id) && surrounded(n, members)),
      );
    const grid = arrange(members, metrics, wide ? 40 : 12);
    children(parentBoxId).push({
      ...area,
      ...grid,
      id: boxId,
      kind: "box",
      members,
      inset: 0,
    });
  }

  const board = children(null);
  if (board.length) arrange(board, metrics, 40, true);

  const { boxes, panels } = boardPositions(board);
  const { listsById, listObstacles, listRuns } = joinPanels(runs, panels);
  const frames = boxFrames(cards, boxes, unit, lists, listRuns, layers);
  return {
    boxes,
    origin,
    lists: listsById,
    listObstacles,
    frames,
    edges: wires,
  };
}

interface GridMetrics {
  width: number;
  side: number;
  header: number;
}

type GridNode = (GridItem & { kind: "card" | "list" }) | GridBox;

interface GridBox extends GridItem {
  kind: "box";
  members: GridNode[];
}

interface GridItem extends Box {
  id: string;
  row: number;
  last: number;
  column: number;
  right: number;
  contentOffsetY: number;
  leaves: number;

  // Extra frames around an item that shares its tracks with another group.
  inset: number;
}

function gridItems(
  cards: Cell[],
  lists: ListCell[],
  layers: readonly BoardBox[],
  { width, side, header }: GridMetrics,
) {
  const groups = new Map<string | null, GridNode[]>();
  const parents = new Map<string, string | null>();
  const leaves: GridNode[] = [];

  function children(parent?: string | null) {
    const id = parent ?? null;
    let members = groups.get(id);
    if (!members) {
      members = [];
      groups.set(id, members);
    }
    return members;
  }

  function add(node: GridNode, parent?: string | null) {
    parents.set(node.id, parent ?? null);
    children(parent).push(node);
    leaves.push(node);
  }

  const initial = { x: 0, y: 0, leaves: 1, inset: 0 };
  for (const c of cards) {
    add(
      {
        ...initial,
        id: c.issueId,
        right: c.column,
        kind: "card",
        row: c.row,
        last: c.row,
        column: c.column,
        width: c.width,
        height: c.height,
        contentOffsetY: 0,
      },
      c.boxId,
    );
  }
  for (const l of lists) {
    add(
      {
        ...initial,
        id: l.listId,
        right: l.column,
        kind: "list",
        row: l.row,
        last: l.row + l.rowSpan - 1,
        column: l.column,
        width: width + side * 2,
        height: 0,
        contentOffsetY: header,
      },
      l.parentBoxId,
    );
  }

  // An empty list has a frame. A branch without cards or lists does not.
  for (let i = layers.length - 1; i >= 0; i--) {
    const { boxId, parentBoxId } = layers[i];
    if (!groups.has(boxId)) continue;
    parents.set(boxId, parentBoxId ?? null);
    children(parentBoxId);
  }
  return { children, parents, leaves };
}

function visibleEdges(
  edges: BotBoard["edges"],
  runs: ListCell[][],
  parents: Map<string, string | null>,
) {
  const group = new Map<string, ListCell[]>();
  for (const run of runs) {
    for (const list of run) group.set(list.listId, run);
  }

  return edges.filter(
    ({ sourceNodeId: from, targetNodeId: to }) =>
      parents.has(from) &&
      parents.has(to) &&
      (!group.has(from) || group.get(from) !== group.get(to)),
  );
}

function boardPositions(board: GridNode[]) {
  const boxes = new Map<string, Box>();
  const panels = new Map<string, Box>();

  // Translate measured rectangles once from parent to child.
  const queue = [...board];
  for (const node of queue) {
    const { x, y, width, height } = node;
    if (node.kind === "box") {
      for (const child of node.members) {
        child.x += x;
        child.y += y;
        queue.push(child);
      }
      continue;
    }

    const positions = node.kind === "card" ? boxes : panels;
    positions.set(node.id, { x, y, width, height });
  }
  return { boxes, panels };
}

function listGroups(lists: ListCell[]) {
  const ordered = lists.toSorted(
    (a, b) => a.row - b.row || a.rowSpan - b.rowSpan || a.column - b.column,
  );
  const runs: ListCell[][] = [];
  for (const list of ordered) {
    const run = runs.at(-1);
    const left = run?.at(-1);
    if (
      run &&
      left &&
      list.joinLeft &&
      list.column === left.column + 1 &&
      list.row === left.row &&
      list.rowSpan === left.rowSpan &&
      list.parentBoxId === left.parentBoxId
    )
      run.push(list);
    else runs.push([list]);
  }
  return runs;
}

function joinPanels(runs: ListCell[][], panels: Map<string, Box>) {
  const listsById = new Map<string, ListFrame>();
  const listObstacles: Box[] = [];
  const listRuns = new Map<string, Box>();
  for (const run of runs) {
    const first = panels.get(run[0].listId);
    const last = panels.get(run[run.length - 1].listId);
    if (!first || !last) continue;
    const { x, y, height } = first;
    const span = last.x + last.width - x;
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
  return { listsById, listObstacles, listRuns };
}

function wireSpace(
  edges: BotBoard["edges"],
  parents: Map<string, string | null>,
) {
  const internal = new Set<string | null>();
  const external = new Set<string>();

  function path(id: string) {
    const branch = [id];
    for (let p = parents.get(id); p; p = parents.get(p)) branch.push(p);
    return branch;
  }

  for (const { sourceNodeId, targetNodeId } of edges) {
    const from = path(sourceNodeId);
    const to = path(targetNodeId);
    // The first common grid sees one internal wire. Below it the same
    // wire enters or leaves a child, so only enclosed nodes need space.
    let common: string | null = null;
    while (from.length && from.at(-1) === to.at(-1)) {
      common = from.pop() ?? null;
      to.pop();
    }
    internal.add(common);
    for (const branch of [from, to]) {
      branch.pop();
      for (const id of branch) external.add(id);
    }
  }
  return { internal, external };
}

function footprint(nodes: GridNode[]) {
  let { row, last, column, right } = nodes[0];
  let leaves = 0;
  for (const n of nodes) {
    row = Math.min(row, n.row);
    last = Math.max(last, n.last);
    column = Math.min(column, n.column);
    right = Math.max(right, n.right);
    leaves += n.leaves;
  }
  return { row, last, column, right, leaves };
}

function sharesCells(area: ReturnType<typeof footprint>, leaves: GridNode[]) {
  if (area.leaves === leaves.length) return false;
  let inside = 0;
  for (const n of leaves) {
    if (
      n.column < area.column ||
      n.column > area.right ||
      n.last < area.row ||
      n.row > area.last
    )
      continue;
    inside++;
    if (inside > area.leaves) return true;
  }
  return false;
}

function surrounded(node: GridNode, members: GridNode[]) {
  const above = members.filter((n) => n.last === node.row - 1);
  const below = members.filter((n) => n.row === node.last + 1);
  const left = members.filter((n) => n.right === node.column - 1);
  const right = members.filter((n) => n.column === node.right + 1);

  return (
    [above, below].every((row) =>
      covers(row, "column", "right", node.column, node.right),
    ) &&
    [left, right].every((col) =>
      covers(col, "row", "last", node.row, node.last),
    )
  );
}

function covers(
  nodes: GridNode[],
  first: "row" | "column",
  end: "last" | "right",
  start: number,
  last: number,
) {
  for (const node of nodes.toSorted((a, b) => a[first] - b[first])) {
    if (node[first] > start) break;
    start = Math.max(start, node[end] + 1);
  }
  return start > last;
}

function arrange(
  nodes: GridNode[],
  { width, header, side }: GridMetrics,
  gap: number,
  root = false,
) {
  const column = columnCenters(nodes, width, side, gap);
  for (const node of nodes) {
    node.x = (column(node.column) + column(node.right) - node.width) / 2;
  }
  const originY = rowBounds(nodes, header, side, gap);

  const outer = nodes.map((n) =>
    n.inset
      ? {
          x: n.x - n.inset * side,
          y: n.y - n.inset * header,
          width: n.width + n.inset * 2 * side,
          height: n.height + n.inset * (header + side),
        }
      : n,
  );
  const rect = bounds(outer[0], outer);
  const x = root ? column(0) - width / 2 : rect.x - side;
  const y = root ? originY : rect.y - header;
  let firstBody = Infinity;
  for (const node of nodes) {
    node.x -= x;
    node.y -= y;
    firstBody = Math.min(firstBody, node.y + node.contentOffsetY);
  }

  return {
    x: 0,
    y: 0,
    width: rect.width + 2 * side,
    height: rect.height + header + side,
    contentOffsetY: firstBody,
  };
}

// A wider frame needs space on both sides of its span. Preserve column
// centers for the cards above and below it, even when one changes boxes.
function columnCenters(
  nodes: GridNode[],
  width: number,
  side: number,
  gap: number,
) {
  const columns = new Map<
    number,
    { left: number; right: number; center: number }
  >();

  function column(index: number) {
    let c = columns.get(index);
    if (!c) {
      c = { left: 0, right: 0, center: 0 };
      columns.set(index, c);
    }
    return c;
  }

  column(0);
  const pitch = width + gap;
  const bySpan = nodes.toSorted(
    (a, b) => a.right - a.column - (b.right - b.column) || a.column - b.column,
  );
  for (const node of bySpan) {
    const start = column(node.column);
    const end = column(node.right);
    let span = width + (node.right - node.column) * pitch;

    // Narrower siblings may have already widened this range.
    if (start !== end) {
      for (const [index, c] of columns) {
        if (index > node.column && index <= node.right) span += c.left;
        if (index >= node.column && index < node.right) span += c.right;
      }
    }
    const extra = (node.width - span) / 2 + node.inset * side;
    start.left = Math.max(start.left, extra);
    end.right = Math.max(end.right, extra);
  }

  let offset = 0;
  for (const [index, c] of [...columns].sort(([a], [b]) => a - b)) {
    offset += c.left;
    c.center = index * pitch + offset + width / 2;
    offset += c.right;
  }
  return (index: number) => column(index).center;
}

interface GridRow {
  body: number;
  end: number;
  starting: GridNode[];
  ending: GridNode[];
}

// Visit only the first and last row of each span. A million empty rows
// or the middle of a long list cost one multiplication between boundaries.
function rowBounds(
  nodes: GridNode[],
  header: number,
  side: number,
  gap: number,
) {
  const rows = new Map<number, GridRow>();

  function row(index: number) {
    let r = rows.get(index);
    if (!r) {
      r = { body: 0, end: 0, starting: [], ending: [] };
      rows.set(index, r);
    }
    return r;
  }

  row(0);
  for (const node of nodes) {
    row(node.row).starting.push(node);
    row(node.last).ending.push(node);
  }

  const spanning = new Set<GridBox>();
  let lists = 0;
  let position = 0;
  let previous: number | undefined;
  for (const [index, r] of [...rows].sort(([a], [b]) => a - b)) {
    const missing = previous === undefined ? 0 : index - previous - 1;
    const emptyHeight = spanning.size && !lists ? 0 : 120;
    position += missing * (emptyHeight + gap);

    r.body = position;
    for (const node of r.starting) {
      const top =
        node.kind === "box"
          ? clearSharedCorners(position, node, spanning, gap)
          : position;
      r.body = Math.max(
        r.body,
        top + node.contentOffsetY + node.inset * header,
      );
      if (node.kind === "list") lists++;
    }

    // A list sets a floor for each body and pays its bottom inset once.
    // A spanning box contributes only what's still missing at its last row.
    const empty = !r.starting.length && !spanning.size;
    r.end = r.body + (lists || empty ? 120 : 0);
    let padding = 0;
    for (const node of r.starting) {
      node.y = r.body - node.contentOffsetY;
      if (node.kind === "box") spanning.add(node);
    }
    for (const node of r.ending) {
      if (node.kind === "list") {
        lists--;
        padding = Math.max(padding, side * (1 + node.inset));
      } else {
        if (node.kind === "box") spanning.delete(node);
        r.end = Math.max(r.end, node.y + node.height + node.inset * side);
      }
    }
    r.end += padding;
    for (const node of r.ending) {
      if (node.kind === "list")
        node.height = r.end - node.y - node.inset * side;
    }

    position = r.end + gap;
    previous = index;
  }
  return row(0).body;
}

// Two diagonal groups can share an empty corner. Only members reaching
// into the lower box's width need to clear its title and contents.
function clearSharedCorners(
  top: number,
  lower: GridBox,
  spanning: Set<GridBox>,
  gap: number,
) {
  for (const upper of spanning) {
    if (upper.right < lower.column || upper.column > lower.right) continue;
    for (const member of upper.members) {
      const x = upper.x + member.x;
      if (x + member.width <= lower.x || x >= lower.x + lower.width) continue;
      top = Math.max(top, upper.y + member.y + member.height + gap);
    }
  }
  return top;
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
