import type { BoardEdge } from "#app/api.js";
import type { Box, Point, Size } from "./geometry.js";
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
  label?: { center: Point };
}
interface Core {
  Graph: new (id: string) => { addNode(node: object): void };
  Node: new (id: string) => object;
  Edge: new (a: object, b: object) => { label?: object };
  GeomGraph: new (graph: object) => object;
  GeomNode: new (node: object) => { boundaryCurve: unknown };
  GeomEdge: new (edge: object) => Geometry;
  GeomLabel: new (label: object, size: object) => object;
  Label: new (edge: object) => object;
  Size: new (w: number, h: number) => object;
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
  EdgeLabelPlacement: {
    constructorGA(graph: object, edges: Geometry[]): { run(): void };
  };
}
export interface Wire {
  key: string;
  d: string;
  arrow: string;
  label?: Box;
  labelId: string | null;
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
  sizes: Map<string, Size>,
): Wire[] {
  const graph = new core.Graph("board");
  const geometry = new core.GeomGraph(graph);
  const nodes = new Map<string, object>();
  for (const [id, b] of boxes) {
    const node = new core.Node(id);
    graph.addNode(node);
    nodes.set(id, node);
    const p = center(b);
    new core.GeomNode(node).boundaryCurve =
      core.CurveFactory.mkRectangleWithRoundedCorners(
        b.width,
        b.height,
        10,
        10,
        new core.Point(p.x, -p.y),
      );
  }
  const paths = edges.map(({ sourceIssueId, targetIssueId, labelId }) => {
    const a = nodes.get(sourceIssueId),
      b = nodes.get(targetIssueId);
    if (!a || !b) throw new Error("Missing endpoint");
    const edge = new core.Edge(a, b);
    const g = new core.GeomEdge(edge);
    g.targetArrowhead = new core.Arrowhead();
    g.targetArrowhead.length = 9;
    const size = labelId ? sizes.get(labelId) : null;
    if (size) {
      edge.label = new core.Label(edge);
      new core.GeomLabel(edge.label, new core.Size(size.width, size.height));
    }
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
  core.EdgeLabelPlacement.constructorGA(geometry, paths).run();
  return paths.map((g, i) => {
    const { sourceIssueId, targetIssueId, labelId } = edges[i];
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
    const size = labelId ? sizes.get(labelId) : null;
    const label =
      g.label && size
        ? {
            x: g.label.center.x - size.width / 2,
            y: -g.label.center.y - size.height / 2,
            ...size,
          }
        : undefined;
    const xs = points.map((pt) => pt.x),
      ys = points.map((pt) => -pt.y);
    const x = Math.min(...xs) - 5,
      y = Math.min(...ys) - 5;
    return {
      key: `${sourceIssueId}:${targetIssueId}:${d}`,
      d,
      arrow,
      labelId,
      label,
      bounds: {
        x,
        y,
        width: Math.max(...xs) - x + 5,
        height: Math.max(...ys) - y + 5,
      },
    };
  });
}
