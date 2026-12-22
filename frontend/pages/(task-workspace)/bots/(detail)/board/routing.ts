import type { BoardEdge } from "#app/api.js";
import type { Box, ListFrame, Point } from "./geometry.js";
import { center } from "./geometry.js";

// Use only MSAGL's geometry distribution, loaded on the first connected graph.
// The production TypeScript build does not install browser test dependencies.
const library = "https://cdn.jsdelivr.net/npm/@msagl/core@1.1.25/dist.min.js";

interface Segment {
  start: Point;
  end: Point;
  parStart: number;
  parEnd: number;
  value(t: number): Point;
  axis0?: unknown;
  axisA?: unknown;
}

interface Geometry {
  targetArrowhead: { tipPosition: Point; length: number };
  curve: Segment & { segs?: Segment[] };
  sourcePort?: object;
  targetPort?: object;
}

interface Core {
  Graph: new (id: string) => { addNode(node: object): void };
  Node: new (id: string) => object;
  Edge: new (a: object, b: object) => object;
  GeomGraph: new (graph: object) => object;
  GeomNode: new (node: object) => { boundaryCurve: unknown };
  GeomEdge: new (edge: object) => Geometry;
  FloatingPort: new (curve: unknown, point: Point) => { Curve: unknown };
  Point: new (x: number, y: number) => Point;
  Arrowhead: new () => Geometry["targetArrowhead"];
  CancelToken: new () => object;
  CurveFactory: {
    mkRectangleWithRoundedCorners(
      w: number,
      h: number,
      rx: number,
      ry: number,
      p: Point,
    ): unknown;
  };
  routeRectilinearEdges(
    graph: object,
    edges: Geometry[],
    token: object,
    padding: number,
    radius: number,
    separation: number,
  ): void;
}

export interface Wire {
  key: string;
  d: string;
  arrow: string;
  bounds: Box;
}

export async function loadRouter() {
  await import(library);
  const core = (globalThis as typeof globalThis & { msagl?: Core }).msagl;
  if (!core) throw new Error("MSAGL unavailable");
  return core;
}

export function route(
  core: Core,
  boxes: Map<string, Box>,
  edges: BoardEdge[],
  endpoints: ReadonlyMap<string, Box>,
  titles: ReadonlyMap<string, Box>,
): Wire[] {
  const graph = new core.Graph("board");
  const geometry = new core.GeomGraph(graph);
  const nodes = new Map<string, object>();
  for (const [id, b] of boxes) {
    const node = new core.Node(id);
    graph.addNode(node);
    nodes.set(id, node);
    new core.GeomNode(node).boundaryCurve = boundary(b);
  }

  const paths = edges.map(({ sourceNodeId, targetNodeId }) => {
    const a = endpoint(sourceNodeId, targetNodeId);
    const b = endpoint(targetNodeId, sourceNodeId);
    const g = new core.GeomEdge(new core.Edge(a.node, b.node));
    if (a.port) g.sourcePort = a.port;
    if (b.port) g.targetPort = b.port;
    g.targetArrowhead = new core.Arrowhead();
    g.targetArrowhead.length = 9;
    return g;
  });

  core.routeRectilinearEdges(
    geometry,
    paths,
    new core.CancelToken(),
    14,
    10,
    14,
  );

  return paths.map((g, i) => {
    const { sourceNodeId, targetNodeId } = edges[i];
    const points = [g.curve.start];
    for (const segment of g.curve.segs ?? [g.curve]) {
      if (
        segment.axis0 ||
        segment.axisA ||
        segment.parEnd - segment.parStart > 1.001
      ) {
        for (let j = 1; j < 12; j++)
          points.push(
            segment.value(
              segment.parStart + ((segment.parEnd - segment.parStart) * j) / 12,
            ),
          );
      }
      points.push(segment.end);
    }

    const p = g.curve.end,
      t = g.targetArrowhead.tipPosition;
    points.push(t);
    const angle = (Math.atan2(p.y - t.y, t.x - p.x) * 180) / Math.PI;
    const d = `M${points.map((point) => `${point.x.toFixed(2)} ${(-point.y).toFixed(2)}`).join("L")}`;
    const arrow = `translate(${t.x} ${-t.y}) rotate(${angle})`;

    const xs = points.map((pt) => pt.x),
      ys = points.map((pt) => -pt.y);
    const x = Math.min(...xs) - 5,
      y = Math.min(...ys) - 5;
    return {
      key: `${sourceNodeId}:${targetNodeId}:${d}`,
      d,
      arrow,
      bounds: {
        x,
        y,
        width: Math.max(...xs) - x + 5,
        height: Math.max(...ys) - y + 5,
      },
    };
  });

  // Route around a joined run as one obstacle, and let wires cross a box.
  // Only the port uses the individual panel or box boundary. Its location
  // guides the approach while MSAGL separates wires along the boundary.
  function endpoint(id: string, other: string) {
    const node = nodes.get(id);
    if (node) return { node };

    const frame = endpoints.get(id);
    const destination = endpoints.get(other);
    if (!frame || !destination) throw new Error("Missing endpoint");

    const { x, y } = contact(frame, center(destination), titles.get(id));
    const curve = boundary(frame);
    const anchor = new core.Node(id);
    new core.GeomNode(anchor).boundaryCurve = curve;
    const port = new core.FloatingPort(curve, new core.Point(x, -y));
    // MSAGL 1.1.25 does not retain the constructor's curve argument.
    port.Curve = curve;
    return { node: anchor, port };
  }

  function boundary(box: Box) {
    const p = center(box);
    return core.CurveFactory.mkRectangleWithRoundedCorners(
      box.width,
      box.height,
      10,
      10,
      new core.Point(p.x, -p.y),
    );
  }
}

// Aim at an exposed side, avoiding joined seams and the box title.
function contact(frame: Box & Partial<ListFrame>, toward: Point, title?: Box) {
  const middle = center(frame);
  const options = [{ x: middle.x, y: frame.y + frame.height }];
  const left = title?.x === frame.x ? title.x + title.width : frame.x;
  const right = title && title.x !== frame.x ? title.x : frame.x + frame.width;
  if (right - left >= 32)
    options.push({
      x: Math.max(left + 16, Math.min(right - 16, middle.x)),
      y: frame.y,
    });
  if (!frame.joinedLeft) options.push({ x: frame.x, y: middle.y });
  if (!frame.joinedRight)
    options.push({ x: frame.x + frame.width, y: middle.y });

  const distance = (p: Point) => Math.hypot(p.x - toward.x, p.y - toward.y);
  return options.reduce((best, p) => (distance(p) < distance(best) ? p : best));
}
