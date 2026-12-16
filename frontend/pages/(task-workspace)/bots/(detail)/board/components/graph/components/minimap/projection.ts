import {
  type Box,
  center,
  type Point,
  type Size,
  type View,
} from "#app/pages/(task-workspace)/bots/(detail)/board/geometry.js";

// The map's SVG uses CSS pixels inside its 1px border. Only the frame's
// aspect ratio is constrained. The drawing always uses one uniform scale.
export function project(content: Box, viewport: Size, space: Size) {
  const width = clamp(
    2 * Math.round(Math.min(viewport.width / 8, viewport.height / 4) / 2),
    128,
    192,
  );
  const ratio = clamp(content.height / content.width, 0.75, 1.25);
  const w = Math.min(width, space.width, Math.floor(space.height / ratio));
  const h = Math.round(w * ratio);
  if (w <= 2 || h <= 2 || !viewport.width || !viewport.height) return null;

  const inner = { width: w - 2, height: h - 2 };
  const padding = Math.min(
    inner.width / 5,
    inner.height / 5,
    inner.width < 145 ? 8 : 10,
  );
  const scale = Math.min(
    (inner.width - padding * 2) / content.width,
    (inner.height - padding * 2) / content.height,
  );
  const c = center(content);
  return {
    ...inner,
    scale,
    x: inner.width / 2 - c.x * scale,
    y: inner.height / 2 - c.y * scale,
  };
}

export type Projection = NonNullable<ReturnType<typeof project>>;

export function visibleRegion(
  map: Projection,
  view: View,
  viewport: Size,
): Box | null {
  const margin = Math.min(5, map.width / 6, map.height / 6);
  const cx = map.x + view.x * map.scale;
  const cy = map.y + view.y * map.scale;
  const dx = (viewport.width * map.scale) / (2 * view.zoom);
  const dy = (viewport.height * map.scale) / (2 * view.zoom);
  const x = Math.max(margin, cx - dx);
  const y = Math.max(margin, cy - dy);
  const right = Math.min(map.width - margin, cx + dx);
  const bottom = Math.min(map.height - margin, cy + dy);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

// When a restored center lies outside the content, a drag can start on
// a clipped corner. Keep the initial center reachable to avoid a jump.
export function destination(
  map: Projection,
  content: Box,
  point: Point,
  drag?: { start: Point; center: Point },
): Point {
  const start = drag?.start ?? map;
  const origin = drag?.center ?? { x: 0, y: 0 };
  const limit = drag?.center ?? content;
  return {
    x: clamp(
      origin.x + (point.x - start.x) / map.scale,
      Math.min(limit.x, content.x),
      Math.max(limit.x, content.x + content.width),
    ),
    y: clamp(
      origin.y + (point.y - start.y) / map.scale,
      Math.min(limit.y, content.y),
      Math.max(limit.y, content.y + content.height),
    ),
  };
}

function clamp(value: number, low: number, high: number) {
  return Math.min(high, Math.max(low, value));
}
