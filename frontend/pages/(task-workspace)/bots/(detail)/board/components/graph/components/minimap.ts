import { html, nothing, type PropertyValues, svg } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { CaffoldElement } from "#app/caffold-element.js";
import {
  type Box,
  bounds,
  type ListFrame,
  type Point,
  type Size,
  type View,
} from "#app/pages/(task-workspace)/bots/(detail)/board/geometry.js";
import { boxColor } from "#app/pages/(task-workspace)/bots/(detail)/board/presentation.js";
import type { Wire } from "#app/pages/(task-workspace)/bots/(detail)/board/routing.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import type { ListItemGeometry } from "../../list-item.js";
import {
  destination,
  type Projection,
  project,
  visibleRegion,
} from "./minimap/projection.js";

import styles from "./minimap.css.js";

type MapFrame = Box & { boxId: string; color: string };
export interface MapList extends ListFrame {
  listId: string;
  color: string;
  unit: number;
  clipHeight: number;
  rows: (ListItemGeometry & { y: number })[];
}

export interface MapCard extends Box {
  id: string;
  title: Box;
  secondLine: boolean;
  rtl: boolean;
  labels: (Box & { color: string })[];
  links: Box[];
}

// Idle -> pressed inside the view -> dragging, or idle -> seeking.
// Only the captured pointer moves. Release or interruption returns to idle.
interface Gesture {
  mode: "pressed" | "dragging" | "seeking";
  id: number;
  start: Point;
  center: Point;
}

@customElement("caffold-board-minimap")
export class CaffoldBoardMinimap extends CaffoldElement {
  static override styles = styles;
  private readonly region = new DrawnRef<SVGRectElement>(this);
  private frames: MapFrame[] = [];
  private lists: MapList[] = [];
  private cards: MapCard[] = [];
  private wires: Wire[] = [];
  private colors = new Map<string, string>();
  private content?: Box;
  @state() private accessor map: Projection | null = null;
  private view?: View;
  private viewport?: Size;
  private gesture?: Gesture;

  override connectedCallback() {
    super.connectedCallback();
    this.hidden = !this.map;
  }

  draw(
    cards: MapCard[],
    wires: Wire[],
    colors: Map<string, string>,
    frames: MapFrame[],
    lists: MapList[],
  ) {
    this.frames = frames;
    this.lists = lists;
    this.cards = cards;
    this.wires = wires;
    this.colors = colors;
    // The graph's scroll extent also includes an empty origin. A distant
    // origin must not shrink the real content to a dot here.
    this.content = bounds(cards[0] ?? lists[0], [
      ...lists,
      ...cards,
      ...frames,
      ...wires.flatMap((w) => (w.label ? [w.bounds, w.label] : [w.bounds])),
    ]);
    this.requestUpdate();
  }

  fit(viewport: Size, space: Size) {
    if (!this.content) return;
    const next = project(this.content, viewport, space);
    const prev = this.map;
    if (
      prev?.width !== next?.width ||
      prev?.height !== next?.height ||
      prev?.scale !== next?.scale ||
      prev?.x !== next?.x ||
      prev?.y !== next?.y ||
      viewport.width !== this.viewport?.width ||
      viewport.height !== this.viewport.height
    ) {
      this.cancel();
      this.viewport = viewport;
      this.map = next;
      this.hidden = !next;
      if (next) {
        this.style.width = `${next.width + 2}px`;
        this.style.height = `${next.height + 2}px`;
      }
    }
  }

  // Native scrolling and zoom only move this one rectangle. Lit owns the
  // drawing; the four attributes on the viewport belong to this method.
  follow(view: View) {
    if (this.view === view) return;
    this.view = view;
    this.positionRegion();
  }

  private positionRegion() {
    const el = this.region.value;
    if (!el || !this.map || !this.viewport || !this.view) return;
    const box = visibleRegion(this.map, this.view, this.viewport);
    el.setAttribute("width", String(box?.width ?? 0));
    if (!box) return;
    el.setAttribute("x", String(box.x));
    el.setAttribute("y", String(box.y));
    el.setAttribute("height", String(box.height));
  }

  protected override updated(changes: PropertyValues) {
    if (changes.has("map")) this.positionRegion();
  }

  override disconnectedCallback() {
    this.cancel();
    super.disconnectedCallback();
  }

  override render() {
    const map = this.map;
    if (!map) return nothing;
    return html`<svg aria-hidden="true" @pointerdown=${this.pointer}
      @pointermove=${this.pointer} @pointerup=${this.pointer}
      @pointercancel=${this.pointer} @lostpointercapture=${this.pointer}>
      <g transform=${`translate(${map.x} ${map.y}) scale(${map.scale})`}>
        ${repeat(
          this.frames,
          (f) => f.boxId,
          (f) =>
            svg`<rect class="frame" x=${f.x} y=${f.y} width=${f.width} height=${f.height} rx="10" style=${boxColor(f.color)} />`,
        )}
        ${repeat(
          this.wires,
          (w) => w.key,
          (w) => svg`<path d=${w.d} />`,
        )}
        ${repeat(this.lists, (l) => l.listId, list)}
        ${repeat(this.cards, (c) => c.id, card)}
        ${repeat(
          this.wires,
          (w) => w.key,
          (w) =>
            w.label && w.labelId
              ? pill(w.label, this.colors.get(w.labelId))
              : nothing,
        )}
      </g>
      <rect class="view" rx="6" ${drawn(this.region)} />
    </svg>`;
  }

  private pointer(e: PointerEvent) {
    const { view, map, content } = this;
    if (!view || !map || !content) return;
    const surface = e.currentTarget as SVGSVGElement;
    if (e.type === "pointerdown") {
      if (this.gesture || !e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      surface.setPointerCapture(e.pointerId);
      this.gesture = {
        id: e.pointerId,
        start: { x: e.clientX, y: e.clientY },
        center: view,
        mode: e.target === this.region.value ? "pressed" : "seeking",
      };
      this.dispatchEvent(
        new CustomEvent("caffold:minimap-start", {
          bubbles: true,
          composed: true,
        }),
      );
    }
    const g = this.gesture;
    if (!g || g.id !== e.pointerId) return;
    if (e.type === "pointercancel" || e.type === "lostpointercapture") {
      this.cancel();
      return;
    }

    const point = { x: e.clientX, y: e.clientY };
    if (g.mode === "pressed") {
      if (Math.hypot(point.x - g.start.x, point.y - g.start.y) >= 3) {
        g.mode = "dragging";
      } else if (e.type !== "pointerup") return;
    }

    const dragging = g.mode === "dragging";
    if (!dragging) {
      const box = surface.getBoundingClientRect();
      point.x -= box.left;
      point.y -= box.top;
    }
    const target = destination(map, content, point, dragging ? g : undefined);
    if (e.type === "pointerup") this.cancel();
    if (target.x !== view.x || target.y !== view.y)
      this.dispatchEvent(
        new CustomEvent("caffold:minimap-move", { detail: target }),
      );
  }

  private cancel() {
    const g = this.gesture;
    this.gesture = undefined;
    const surface = this.region.value?.ownerSVGElement;
    if (g && surface?.hasPointerCapture(g.id))
      surface.releasePointerCapture(g.id);
  }
}

function list(list: MapList) {
  const side = list.unit * 0.75;
  const top = list.unit * 2.5;
  const width = list.width - 2 * side;
  const height = list.height - top - side;

  return svg`
    <g transform=${`translate(${list.x} ${list.y})`} class="list">
      <path class="frame" d=${listOutline(list)} style=${boxColor(list.color)} />
      <rect class="box" x=${side} y=${top} width=${width} height=${height} rx="10"/>
      <svg x=${side} y=${top} width=${width} height=${list.clipHeight} overflow="hidden">
        ${list.rows.map((row) => listRow(row, width))}
      </svg>
    </g>
  `;
}

function listOutline({ width, height, joinedLeft, joinedRight }: ListFrame) {
  // An open left side fills to the edge without stroking the divider twice.
  const start = joinedLeft ? "M0 0" : "M10 0";
  const right = joinedRight
    ? `H${width} V${height}`
    : `H${width - 10} a10 10 0 0 1 10 10 V${height - 10} a10 10 0 0 1 -10 10`;
  const left = joinedLeft
    ? "H0"
    : "H10 a10 10 0 0 1 -10 -10 V10 a10 10 0 0 1 10 -10 Z";
  return `${start} ${right} ${left}`;
}

function listRow(row: MapList["rows"][number], width: number) {
  const { title, lineHeight, rtl } = row;
  const lines = Math.round(title.height / lineHeight);

  return svg`
    <g transform=${`translate(0 ${row.y})`}>
      ${row.y ? svg`<rect class="divider" x="16" width=${width - 32} height="3"/>` : nothing}
      ${Array.from({ length: lines }, (_, index) => {
        const length = Math.min(title.width, index ? 88 : 138);
        const x = rtl ? title.x + title.width - length : title.x;
        const y = title.y + (index + 0.5) * lineHeight - 6;
        return svg`<rect class="bar" x=${x} y=${y} width=${length} height="12" rx="5"/>`;
      })}
      ${row.labels.map((label) => pill(label, label.color))}
      ${row.connections.map((link) => {
        const x = rtl ? link.x + link.width - 122 : link.x;
        const y = link.y + link.height / 2 - 4.5;
        return svg`<rect class="bar" x=${x} y=${y} width="122" height="9" rx="5"/>`;
      })}
    </g>
  `;
}

function card(c: MapCard) {
  const line = c.title.height / (c.secondLine ? 2 : 1);
  const bar = (box: Box, width: number, y: number, h: number, inset = 0) => {
    const w = Math.min(width, box.width - inset);
    const x = c.rtl ? box.x + box.width - inset - w : box.x + inset;
    return svg`<rect class="bar" x=${x} y=${y - h / 2} width=${w} height=${h} rx="5" />`;
  };
  return svg`<g transform=${`translate(${c.x} ${c.y})`}>
    <rect class="box" width=${c.width} height=${c.height} rx="13" />
    ${bar(c.title, 138, c.title.y + line / 2, 12)}
    ${c.secondLine ? bar(c.title, 88, c.title.y + line * 1.5, 12) : nothing}
    ${c.labels.map((l) => pill(l, l.color))}
    ${c.links.map(
      (l) => svg`<g class="link-row">
       ${bar(l, 12, l.y + l.height / 2, 12)}
       ${bar(l, 103, l.y + l.height / 2, 10, 21)}
     </g>`,
    )}
  </g>`;
}

function pill(box: Box, color?: string) {
  const ink = `var(--board-label-${color ?? "gray"}-fg)`;
  return svg`<rect class="pill" x=${box.x} y=${box.y} width=${box.width} height=${box.height} rx="10" fill=${ink} stroke=${ink} />`;
}

declare global {
  interface HTMLElementEventMap {
    "caffold:minimap-move": CustomEvent<Point>;
  }
}
