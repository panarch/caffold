import { html, nothing, type PropertyValues, svg } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
} from "#app/action-hints.js";
import type { BoardIssue, BotBoard, BotScheduleList } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import {
  bounds,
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
import { badge, taskState } from "../presentation.js";
import { loadRouter, route, type Wire } from "../routing.js";
import { copy } from "./graph.locale.js";

import labelStyle from "../component-styles/labels.css.js";
import styles from "./graph.css.js";

@customElement("caffold-issue-graph")
export class CaffoldIssueGraph extends CaffoldElement {
  static override styles = [scopedStyle(labelStyle, ".badge"), styles];
  @property({ attribute: false }) accessor data!: BotBoard;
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
  @property({ attribute: false }) accessor jump: string | null = null;
  @property({ attribute: false }) accessor arrived!: () => void;
  @state() private accessor wires: Wire[] = [];
  @state() private accessor failed = false;
  @state() private accessor ready = false;
  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly viewport = new DrawnRef<HTMLDivElement>(this);
  private readonly sheet = new DrawnRef<HTMLDivElement>(this);
  private readonly world = new DrawnRef<HTMLDivElement>(this);
  private readonly cards = new DrawnRefs<HTMLButtonElement>(this);
  private readonly measures = new DrawnRefs<HTMLElement>(this);
  private readonly sizes = new ResizeObserver(() => this.measure());
  private readonly resize = new ResizeObserver(() => this.position());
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
    return this.hints.scope(pull);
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
    if (changes.has("data") || changes.has("schedules")) {
      this.sizes.disconnect();
      for (const issue of this.data.issues) {
        const card = this.cards.get(issue.issueId);
        if (card) this.sizes.observe(card);
      }
      for (const label of this.usedLabels) {
        const el = this.measures.get(label.labelId);
        if (el) this.sizes.observe(el);
      }
      if (this.viewport.value) this.resize.observe(this.viewport.value);
      this.measure();
    }
    if (this.ready) {
      this.position();
      if (this.jump && this.layout.boxes.has(this.jump)) {
        const target = this.layout.boxes.get(this.jump);
        if (target && this.view) {
          this.move({ ...center(target), zoom: this.view.zoom });
          this.arrived();
        }
      }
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
    if (signature === this.signature) return;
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
    this.extent = bounds(origin, [
      ...boxes.values(),
      ...wires.flatMap((w) => (w.label ? [w.bounds, w.label] : [w.bounds])),
    ]);
    if (!this.view) {
      this.view = savedView(this.data.botId) ?? { ...center(origin), zoom: 1 };
    }
    this.ready = true;
    this.requestUpdate();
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
    if (!el || !v || !this.positioned) return;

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
       @keydown=${this.cancelJump}>
      <div class="sheet" ${drawn(this.sheet)} ?data-ready=${this.ready} ?data-moving=${this.positioned}>
       <div class="world" ${drawn(this.world)}>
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
    ${this.failed && data.edges.length ? html`<span class="error" role="alert">${message(copy.lines)}</span>` : nothing}`;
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
function translate(p: Point) {
  return `translate:${p.x}px ${p.y}px`;
}
