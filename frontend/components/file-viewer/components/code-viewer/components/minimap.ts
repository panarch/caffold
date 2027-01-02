import { html, nothing, svg } from "lit";
import { customElement, state } from "lit/decorators.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import {
  type MinimapBar,
  type MinimapLine,
  minimapBars,
  minimapRemovals,
} from "./minimap/bars.js";

import styles from "./minimap.css.js";

// The map's drawing in pixels, inside its 1px border.
const WIDTH = 94;
const PADDING = 7;

const BAR_HEIGHT = 2;
const BAR_STEP = 3;

const ADDED_MARK_WIDTH = 3;
const REMOVAL_HEIGHT = 2;

const MIN_VIEW_HEIGHT = 14;

// The part of the code in view: how far it is scrolled, from 0 at the top to 1
// at the last line, and the share of the code's height it shows.
export interface MinimapView {
  progress: number;
  share: number;
}

export interface MinimapMoveDetail {
  progress: number;
}

/**
 * The code in miniature over its corner. `draw` takes the lines as they stand
 * on screen and the lines after which others were removed, and `follow` the part
 * in view. A press or a drag asks, with `caffold:code-minimap-move`, for the
 * code at the pointer.
 */
@customElement("caffold-code-minimap")
export class CaffoldCodeMinimap extends CaffoldElement {
  static override styles = styles;

  @state()
  private accessor bars: MinimapBar[] = [];

  @state()
  private accessor removals: number[] = [];

  private readonly region = new DrawnRef<SVGRectElement>(this);
  private view: MinimapView = { progress: 0, share: 1 };

  draw(lines: MinimapLine[], removedAfter: number[], maxHeight: number) {
    const room = maxHeight - 2 * PADDING - 2;
    const maxBars = Math.max(1, Math.floor(room / BAR_STEP));

    this.bars = minimapBars(lines, maxBars);
    this.removals = minimapRemovals(lines, removedAfter, this.bars.length);
  }

  // Scrolling moves this one rectangle and leaves the bars as they are.
  follow(view: MinimapView) {
    this.view = view;
    this.placeRegion();
  }

  override render() {
    return html`<svg
      aria-hidden="true"
      width=${WIDTH}
      height=${this.barsHeight + 2 * PADDING}
      @pointerdown=${this.press}
      @pointermove=${this.seek}
    >
      ${this.bars.map(drawBar)}
      ${this.removals.map(drawRemoval)}
      <rect
        ${drawn(this.region)}
        class="view"
        x="3.5"
        width=${WIDTH - 7}
        rx="4.5"
      />
    </svg>`;
  }

  override updated() {
    this.placeRegion();
  }

  private placeRegion() {
    const travel = this.barsHeight - this.viewHeight;
    const top = PADDING + this.view.progress * travel;

    this.region.value?.setAttribute("y", String(top - 0.5));
    this.region.value?.setAttribute("height", String(this.viewHeight + 1));
  }

  private press(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0) {
      return;
    }

    event.preventDefault();
    (event.currentTarget as Element).setPointerCapture(event.pointerId);
    this.seek(event);
  }

  // Pressed or dragged, the middle of the view goes to the pointer.
  private seek(event: PointerEvent) {
    const surface = event.currentTarget as Element;
    if (!surface.hasPointerCapture(event.pointerId)) {
      return;
    }

    const y = event.clientY - surface.getBoundingClientRect().top - PADDING;
    const travel = this.barsHeight - this.viewHeight;
    const progress = (y - this.viewHeight / 2) / travel;

    this.dispatchEvent(
      new CustomEvent<MinimapMoveDetail>("caffold:code-minimap-move", {
        detail: { progress: Math.min(1, Math.max(0, progress)) },
      }),
    );
  }

  private get barsHeight() {
    return this.bars.length * BAR_STEP;
  }

  private get viewHeight() {
    const height = Math.max(MIN_VIEW_HEIGHT, this.view.share * this.barsHeight);
    return Math.min(height, this.barsHeight);
  }
}

function drawBar({ start, length, added }: MinimapBar, index: number) {
  const y = PADDING + index * BAR_STEP;
  const room = WIDTH - 2 * PADDING;

  return svg`<g>
    ${
      added
        ? svg`
            <rect class="band" y=${y} width=${WIDTH} height=${BAR_STEP} />
            <rect class="mark" y=${y} width=${ADDED_MARK_WIDTH} height=${BAR_STEP} />
          `
        : nothing
    }
    <rect
      class=${added ? "mark" : "bar"}
      x=${PADDING + start * room}
      y=${y + (BAR_STEP - BAR_HEIGHT) / 2}
      width=${length * room}
      height=${BAR_HEIGHT}
    />
  </g>`;
}

// On the boundary between bars, in the margin right of them.
function drawRemoval(barsAbove: number) {
  return svg`<rect
    class="removal"
    x=${WIDTH - PADDING}
    y=${PADDING + barsAbove * BAR_STEP - REMOVAL_HEIGHT / 2}
    width=${PADDING}
    height=${REMOVAL_HEIGHT}
  />`;
}

declare global {
  interface HTMLElementTagNameMap {
    "caffold-code-minimap": CaffoldCodeMinimap;
  }

  interface HTMLElementEventMap {
    "caffold:code-minimap-move": CustomEvent<MinimapMoveDetail>;
  }
}
