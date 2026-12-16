import { html, nothing, type PropertyValues, svg } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  withActionHintOcclusionRoots,
} from "#app/action-hints.js";
import type {
  BoardBox,
  BoardIssue,
  BotBoard,
  BotScheduleList,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import {
  type BoardTarget,
  type Box,
  bounds,
  boxFrames,
  center,
  fit,
  type Point,
  place,
  type Size,
  savedView,
  saveView,
  selectedPreset,
  type View,
  type ViewPreset,
} from "../geometry.js";
import { badge, boxColor, taskState } from "../presentation.js";
import { loadRouter, route, type Wire } from "../routing.js";
import { copy } from "./graph.locale.js";
import "./graph/components/minimap.js";
import type {
  CaffoldBoardMinimap,
  MapCard,
} from "./graph/components/minimap.js";

import labelStyle from "../component-styles/labels.css.js";
import styles from "./graph.css.js";

@customElement("caffold-issue-graph")
export class CaffoldIssueGraph extends CaffoldElement {
  static override styles = [scopedStyle(labelStyle, ".badge"), styles];
  @property({ attribute: false }) accessor data!: BotBoard;
  @property({ type: Boolean }) accessor minimap = false;
  @property({ attribute: false })
  accessor schedules: BotScheduleList["schedules"] = [];
  @property({ attribute: false }) accessor select!: (
    id: string,
    opener: HTMLElement,
  ) => void;
  @property({ attribute: false }) accessor zoomChanged!: (
    scale: number,
    selected: ViewPreset | "",
  ) => void;
  @property({ attribute: false }) accessor cancelJump!: () => void;
  @property({ attribute: false }) accessor jump: BoardTarget | null = null;
  @property({ attribute: false }) accessor locateBox!: (id: string) => void;
  @state() private accessor frames: (BoardBox & Box)[] = [];
  private press?: { x: number; y: number; pointer: number };
  @property({ attribute: false }) accessor arrived!: () => void;
  @state() private accessor wires: Wire[] = [];
  @state() private accessor failed = false;
  @state() private accessor ready = false;
  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly viewport = new DrawnRef<HTMLDivElement>(this);
  private readonly sheet = new DrawnRef<HTMLDivElement>(this);
  private readonly world = new DrawnRef<HTMLDivElement>(this);
  private readonly map = new DrawnRef<CaffoldBoardMinimap>(this);
  private readonly mapSpace = new DrawnRef<HTMLDivElement>(this);
  private readonly cards = new DrawnRefs<HTMLButtonElement>(this);
  private readonly measures = new DrawnRefs<HTMLElement>(this);
  private readonly sizes = new ResizeObserver(() => this.measure());
  private readonly resize = new ResizeObserver(() => {
    this.fitMap();
    this.position();
  });
  private view: View | null = null;
  private layout = place([]);
  private extent = this.layout.origin;
  private signature = "";
  private router?: Awaited<ReturnType<typeof loadRouter>>;
  private loading = false;
  private scrollOrigin = { x: 0, y: 0 };
  private positioned = false;

  override disconnectedCallback() {
    this.sizes.disconnect();
    this.resize.disconnect();
    this.persist();
    super.disconnectedCallback();
  }

  actionHintScope(pull: ActionHintPull) {
    const map = this.map.value;
    return withActionHintOcclusionRoots(
      this.hints.scope(pull),
      map && !map.hidden ? [map] : [],
    );
  }

  scrollSurfaceScope() {
    return this.surfaces.scope({
      scopeId: `board:${this.data.botId}`,
      label: message(copy.board),
      clipRoots: [this],
    });
  }

  private get usedLabels() {
    const ids = new Set(this.data.edges.map((e) => e.labelId));
    return this.data.labels.filter((l) => ids.has(l.labelId));
  }

  protected override updated(changes: PropertyValues<this>) {
    // The first measurement schedules a render with real card positions.
    // Only that render can start a jump or enable transitions for later moves.
    const renderedLayout = this.ready;
    if (
      changes.has("data") ||
      changes.has("schedules") ||
      changes.has("minimap")
    ) {
      this.sizes.disconnect();
      for (const issue of this.data.issues) {
        const card = this.cards.get(issue.issueId);
        if (!card) continue;
        this.sizes.observe(card);
        if (this.minimap) {
          for (const part of card.querySelectorAll("strong,.badge,.link"))
            this.sizes.observe(part);
        }
      }
      for (const label of this.usedLabels) {
        const el = this.measures.get(label.labelId);
        if (el) this.sizes.observe(el);
      }
      this.resize.disconnect();
      if (this.viewport.value) this.resize.observe(this.viewport.value);
      if (this.mapSpace.value) this.resize.observe(this.mapSpace.value);
      this.measure();
    }
    if (renderedLayout) {
      this.position();
      const el = this.viewport.value;
      if (
        !this.jump ||
        this.loading ||
        !this.view ||
        !el?.clientWidth ||
        !el.clientHeight
      )
        return;
      const { kind, id } = this.jump;
      if (kind === "box") {
        const frame = this.frames.find((f) => f.boxId === id);
        if (!frame) return;
        this.move(
          fit(frame, { width: el.clientWidth, height: el.clientHeight }),
        );
      } else {
        const target = this.layout.boxes.get(id);
        if (!target) return;
        this.move({ ...center(target), zoom: this.view.zoom });
      }
      this.arrived();
    }
  }

  private measure() {
    if (!this.isConnected || !this.viewport.value?.clientWidth) return;
    const cells = this.data.issues.map(({ issueId, row, column }) => {
      const el = this.cards.get(issueId);
      return {
        issueId,
        row,
        column,
        width: el?.offsetWidth ?? 0,
        height: el?.offsetHeight ?? 0,
      };
    });
    if (cells.some((c) => !c.width || !c.height)) return;
    const sizes = new Map<string, Size>();
    for (const { labelId } of this.usedLabels) {
      const el = this.measures.get(labelId);
      if (el)
        sizes.set(labelId, { width: el.offsetWidth, height: el.offsetHeight });
    }
    const { edges } = this.data;
    const signature = JSON.stringify([cells, edges, Array.from(sizes)]);
    // Recoloring a label or rewrapping the card's contents can change the
    // map without changing a single input to the router.
    if (signature === this.signature) {
      this.updateFrames();
      return;
    }
    if (edges.length && !this.router && !this.failed) {
      if (!this.loading) void this.load();
      return;
    }
    this.signature = signature;
    this.layout = place(cells);
    const { origin, boxes } = this.layout;
    let wires: Wire[] = [];
    try {
      if (this.router && edges.length)
        wires = route(this.router, boxes, edges, sizes);
      this.failed = Boolean(edges.length && !this.router);
    } catch {
      this.failed = true;
    }
    this.wires = wires;
    if (!this.view) {
      this.view = savedView(this.data.botId) ?? { ...center(origin), zoom: 1 };
    }
    this.ready = true;
    this.updateFrames();
  }

  // Membership and appearance change independently of routing inputs.
  private updateFrames() {
    const { origin, boxes } = this.layout;
    const unit = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    const frames = boxFrames(this.data.issues, boxes, unit);
    this.frames = this.data.boxes.flatMap((box) => {
      const rect = frames.get(box.boxId);
      return rect ? [{ ...box, ...rect }] : [];
    });
    this.extent = bounds(origin, [
      ...boxes.values(),
      ...this.frames,
      ...this.wires.flatMap((w) =>
        w.label ? [w.bounds, w.label] : [w.bounds],
      ),
    ]);
    this.drawMap();
  }

  private drawMap() {
    const map = this.map.value;
    if (!map) return;
    const cards: MapCard[] = [];
    for (const [id, box] of this.layout.boxes) {
      const el = this.cards.get(id);
      const title = el?.querySelector("strong");
      if (!el || !title) return;
      cards.push({
        ...box,
        id,
        title: insideCard(title),
        secondLine:
          title.offsetHeight >
          Number.parseFloat(getComputedStyle(title).lineHeight) * 1.5,
        rtl: getComputedStyle(el).direction === "rtl",
        labels: Array.from(
          el.querySelectorAll<HTMLElement>(".badge"),
          (badge) => ({
            ...insideCard(badge),
            color: badge.dataset.color ?? "gray",
          }),
        ),
        links: Array.from(
          el.querySelectorAll<HTMLElement>(".link"),
          insideCard,
        ),
      });
    }
    const colors = new Map<string, string>();
    for (const { labelId } of this.usedLabels) {
      const badge = this.measures
        .get(labelId)
        ?.querySelector<HTMLElement>(".badge");
      if (badge?.dataset.color) colors.set(labelId, badge.dataset.color);
    }
    map.draw(cards, this.wires, colors, this.frames);
    this.fitMap();
  }

  private fitMap() {
    const space = this.mapSpace.value,
      el = this.viewport.value;
    if (!el || !space) return;
    this.map.value?.fit(
      { width: el.clientWidth, height: el.clientHeight },
      { width: space.clientWidth, height: space.clientHeight },
    );
  }

  private async load() {
    this.loading = true;
    try {
      this.router = await loadRouter();
    } catch {
      this.failed = true;
    }
    this.loading = false;
    if (this.isConnected) this.measure();
  }

  private position() {
    const el = this.viewport.value,
      sheet = this.sheet.value,
      world = this.world.value,
      v = this.view;
    if (!v || !el?.clientWidth || !el.clientHeight || !sheet || !world) return;
    const b = this.extent,
      z = v.zoom;
    // Native scroll space includes half a viewport on each side. The common
    // translation keeps the world under the same point when its bounds change.
    const left = Math.min(b.x, v.x),
      top = Math.min(b.y, v.y);
    const width = (Math.max(b.x + b.width, v.x) - left) * z + el.clientWidth;
    const height = (Math.max(b.y + b.height, v.y) - top) * z + el.clientHeight;
    sheet.style.width = `${Math.ceil(width)}px`;
    sheet.style.height = `${Math.ceil(height)}px`;
    world.style.transform = `translate(${el.clientWidth / 2 - left * z}px,${el.clientHeight / 2 - top * z}px) scale(${z})`;
    this.scrollOrigin = { x: left, y: top };
    // WebKit truncates a restored scroll offset such as 130.99999999999997.
    el.scrollLeft = Math.round((v.x - left) * z);
    el.scrollTop = Math.round((v.y - top) * z);
    this.positioned = true;
    this.reportZoom(el, v);
  }

  private scrolled() {
    const el = this.viewport.value,
      v = this.view;
    // A queued scroll can arrive after detachment with both offsets reset to zero.
    if (!this.isConnected || !el || !v || !this.positioned) return;

    // A scroll fired by position() must not shift the exact center by a
    // fraction of a pixel on every zoom.
    const { x, y } = this.scrollOrigin;
    if (
      el.scrollLeft === Math.round((v.x - x) * v.zoom) &&
      el.scrollTop === Math.round((v.y - y) * v.zoom)
    )
      return;

    this.view = {
      x: x + el.scrollLeft / v.zoom,
      y: y + el.scrollTop / v.zoom,
      zoom: v.zoom,
    };
    this.reportZoom(el, this.view);
    this.persist();
  }

  private reportZoom(el: HTMLElement, view: View) {
    this.map.value?.follow(view);
    this.zoomChanged(
      view.zoom,
      selectedPreset(view, this.layout.origin, this.fittedView(el)),
    );
  }

  private fittedView(el: HTMLElement) {
    return fit(this.extent, { width: el.clientWidth, height: el.clientHeight });
  }

  private persist() {
    if (this.view && this.positioned) saveView(this.data.botId, this.view);
  }

  private move(v: View) {
    this.view = v;
    this.position();
    this.persist();
  }

  pan(offset: Point) {
    this.cancelJump();
    this.viewport.value?.scrollBy(offset.x, offset.y);
    // Keep the native scroll limits and accept the new center before a
    // second key (for example Escape) can re-render the board.
    this.scrolled();
  }

  // Native Tab navigation scrolls the canvas but cannot see its overlay.
  // Restoring focus from a dialog must not change the saved view.
  private revealAfterTab(event: KeyboardEvent) {
    const map = this.map.value;
    if (event.key !== "Tab" || !map || map.hidden || !this.view) return;
    const card = event.target;
    if (!(card instanceof HTMLButtonElement) || !card.matches(":focus-visible"))
      return;
    const rect = card.getBoundingClientRect();
    const cover = map.getBoundingClientRect();
    if (
      rect.left >= cover.right ||
      rect.top >= cover.bottom ||
      rect.bottom <= cover.top ||
      rect.right <= cover.left
    )
      return;
    if (card.dataset.box) {
      // A frame can span many screens. Keep the focused title in view.
      const frame = this.frames.find((f) => f.boxId === card.dataset.box);
      if (frame)
        this.move({ ...this.view, y: frame.y + card.offsetHeight / 2 });
      return;
    }
    const box = this.layout.boxes.get(card.dataset.issue ?? "");
    if (box) this.move({ ...center(box), zoom: this.view.zoom });
  }

  private mapMove(event: CustomEvent<Point>) {
    if (this.view) this.move({ ...event.detail, zoom: this.view.zoom });
  }

  adjust(value: number | ViewPreset) {
    const el = this.viewport.value,
      v = this.view;
    if (!el || !v) return;
    this.cancelJump();
    if (value === "origin")
      this.move({ ...center(this.layout.origin), zoom: v.zoom });
    else if (value === "fit") this.move(this.fittedView(el));
    else this.move({ ...v, zoom: value });
  }

  override render() {
    const data = this.data;
    const cards = [...data.issues].sort((a, b) =>
      a.issueId.localeCompare(b.issueId),
    );
    return html`
    <div class="viewport" dir="ltr" ${drawn(this.viewport)}
       ${this.surfaces.surface({ id: "canvas", axes: ["horizontal", "vertical"] })}
       @scroll=${this.scrolled} @pointerdown=${this.cancelJump} @wheel=${this.cancelJump}
       @keydown=${this.cancelJump} @keyup=${this.revealAfterTab}>
      <div class="sheet" ${drawn(this.sheet)} ?data-ready=${this.ready} ?data-moving=${this.positioned}>
       <div class="world" ${drawn(this.world)}>
        ${repeat(
          this.frames,
          (f) => f.boxId,
          (f) => this.frame(f),
        )}
        <svg aria-hidden="true" width="1" height="1">
         ${repeat(
           this.wires,
           (w) => w.key,
           (w) =>
             svg`<g class="edge"><path class="wire" d=${w.d} /><path d="M -1 0 L -9 -4 L -8 0 L -9 4 Z" transform=${w.arrow} /></g>`,
         )}
        </svg>
        ${repeat(
          cards,
          (c) => c.issueId,
          (c) => this.card(c),
        )}
        ${repeat(
          this.usedLabels,
          (l) => l.labelId,
          (l) =>
            html`<span class="measurement edge-label" aria-hidden="true" ${drawn(this.measures.of(l.labelId))}>${badge(l)}</span>`,
        )}
        ${repeat(
          this.wires,
          (w) => w.key,
          (w) => {
            const label = data.labels.find((l) => l.labelId === w.labelId);
            if (!w.label || !label) return nothing;
            return html`<span class="edge edge-label" aria-hidden="true" style=${translate(w.label)} title=${label.name}>${badge(label)}</span>`;
          },
        )}
       </div>
      </div>
    </div>
    <div class="overlay">
      ${this.failed && data.edges.length ? html`<span class="error" role="alert">${message(copy.lines)}</span>` : nothing}
      ${
        this.minimap
          ? html`<div class="map-space" ${drawn(this.mapSpace)}>
        <caffold-board-minimap ${drawn(this.map)} @caffold:minimap-start=${this.cancelJump}
          @caffold:minimap-move=${this.mapMove}></caffold-board-minimap>
      </div>`
          : nothing
      }
    </div>`;
  }

  private frame(f: BoardBox & Box) {
    const style = `${translate(f)};width:${f.width}px;height:${f.height}px;${boxColor(f.color)}`;
    return html`<div class="frame" style=${style}>
      <button type="button" class="tab" data-box=${f.boxId} title=${f.name} dir="auto"
        ${this.hints.button({ id: `box:${f.boxId}`, label: f.name, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE, clipRoots: () => [this.viewport.value] })}
        @pointerdown=${this.startPress} @pointermove=${this.trackPress} @pointerup=${this.trackPress}
        @pointercancel=${this.cancelPress} @click=${this.chooseBox}>${f.name}</button>
    </div>`;
  }

  private startPress(e: PointerEvent) {
    (e.currentTarget as HTMLButtonElement).setPointerCapture(e.pointerId);
    this.press = { x: e.clientX, y: e.clientY, pointer: e.pointerId };
  }

  private trackPress(e: PointerEvent) {
    if (
      this.press?.pointer === e.pointerId &&
      Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > 4
    )
      this.cancelPress();
  }

  private cancelPress() {
    this.press = undefined;
  }

  private chooseBox(e: MouseEvent) {
    // Native keyboard and Action Hint activation have no preceding pointer.
    if (e.detail && !this.press) return;
    this.cancelPress();
    const id = (e.currentTarget as HTMLButtonElement).dataset.box;
    if (id) this.locateBox(id);
  }

  private card(c: BoardIssue) {
    const task = this.data.tasks.find((t) => t.taskId === c.taskId);
    const schedules = this.schedules.filter((s) => s.issueId === c.issueId);
    const tags = this.data.labels.filter((l) => c.labelIds.includes(l.labelId));
    const box = this.layout.boxes.get(c.issueId);
    return html`<button type="button" class="card" dir="auto" data-issue=${c.issueId}
      ${drawn(this.cards.of(c.issueId))}
      ${this.hints.button({ id: `issue:${c.issueId}`, label: c.title, action: ACTION_HINT_ACTION.BUTTON_ACTIVATE, clipRoots: () => [this.viewport.value] })}
      style=${box ? translate(box) : "visibility:hidden"} aria-haspopup="dialog"
      @click=${(e: Event) => this.select(c.issueId, e.currentTarget as HTMLElement)}>
     <strong>${c.title}</strong>
     ${tags.length ? html`<span class="badges">${tags.map(badge)}</span>` : nothing}
     ${
       task || schedules.length
         ? html`<span class="links">
       ${task ? html`<span class="link">${inlineIcon("ListTodo", "", "small")}<bdi>${task.title}</bdi>${taskState(task)}</span>` : nothing}
       ${schedules.map((schedule) => html`<span class="link schedule">${inlineIcon("CalendarClock", "", "small")}<bdi>${schedule.name}</bdi></span>`)}
     </span>`
         : nothing
     }
   </button>`;
  }
}

// The positioned card is the offset parent for these in-flow parts.
// Offsets ignore both the world zoom and the card's animated translation.
function insideCard(el: HTMLElement): Box {
  return {
    x: el.offsetLeft + 1,
    y: el.offsetTop + 1,
    width: el.offsetWidth,
    height: el.offsetHeight,
  };
}

function translate(p: Point) {
  return `translate:${p.x}px ${p.y}px`;
}
