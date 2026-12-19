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
  BoardLabel,
  BoardList,
  BotBoard,
  BotScheduleList,
} from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { message } from "#app/localization.js";
import { scopedStyle } from "#app/scoped-style.js";
import { ScrollSurfaces } from "#app/scroll-scope.js";
import { containsAcrossShadowRoots } from "#app/shadow-roots.js";
import { DrawnRef, DrawnRefs, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import {
  type BoardTarget,
  type Box,
  bounds,
  boxFrames,
  boxTitles,
  center,
  fit,
  type Point,
  pinchView,
  place,
  type Size,
  savedView,
  saveView,
  selectedPreset,
  type View,
  type ViewPreset,
} from "../geometry.js";
import {
  boxColor,
  emptyListMessage,
  labelColors,
  members,
} from "../presentation.js";
import { loadRouter, route, type Wire } from "../routing.js";
import { copy } from "./graph.locale.js";
import "./list-item.js";
import "./task-state.js";
import "./graph/components/minimap.js";
import type {
  CaffoldBoardMinimap,
  MapCard,
  MapList,
} from "./graph/components/minimap.js";

import labelStyle from "../component-styles/labels.css.js";
import listItemButtonStyle from "../component-styles/list-item-button.css.js";
import styles from "./graph.css.js";

// WebKit reports a trackpad pinch as a cumulative scale.
type PinchEvent = TouchEvent | (MouseEvent & { scale: number });

@customElement("caffold-issue-graph")
export class CaffoldIssueGraph extends CaffoldElement {
  static override styles = [
    scopedStyle(labelStyle, ".badge"),
    scopedStyle(listItemButtonStyle, ".list-item-button"),
    styles,
  ];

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
  @property({ attribute: false }) accessor locateList!: (id: string) => void;
  @property({ attribute: false }) accessor showList!: (
    id: string,
    opener: HTMLElement,
  ) => void;
  @property({ attribute: false }) accessor focusTools!: () => void;

  private restoreAfterRender?: () => void;
  private readonly rows = new DrawnRefs<HTMLButtonElement>(this);
  private readonly headings = new DrawnRefs<HTMLButtonElement>(this);
  private readonly footers = new DrawnRefs<HTMLButtonElement>(this);
  private readonly footerLabels = new DrawnRefs<HTMLElement>(this);
  private readonly clips = new DrawnRefs<HTMLElement>(this);

  private drag?: {
    pointer: number;
    x: number;
    y: number;
    left: number;
    top: number;
    moved: boolean;
  };

  @state() private accessor frames: (BoardBox & Box)[] = [];
  private press?: { x: number; y: number; pointer: number };
  private pinch?: {
    input: "touch" | "trackpad";
    view: View;
    offset: Point;
    distance: number;
  };
  @property({ attribute: false }) accessor arrived!: () => void;
  @state() private accessor wires: Wire[] = [];
  @state() private accessor failed = false;
  @state() private accessor ready = false;
  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly viewport = new DrawnRef<HTMLDivElement>(this);
  private readonly sheet = new DrawnRef<HTMLDivElement>(this);
  private readonly map = new DrawnRef<CaffoldBoardMinimap>(this);
  private readonly mapSpace = new DrawnRef<HTMLDivElement>(this);
  private readonly cards = new DrawnRefs<HTMLButtonElement>(this);
  private readonly measures = new DrawnRefs<HTMLElement>(this);
  private readonly titleMeasures = new DrawnRefs<HTMLElement>(this);
  private readonly sizes = new ResizeObserver(() => this.measure());
  private readonly resize = new ResizeObserver(() => {
    this.fitMap();
    this.position();
  });
  private view: View | null = null;
  private layout = place([]);
  private extent = this.layout.origin;
  @state() private accessor rtl = false;
  private mapDirty = false;
  private signature = "";
  private router?: Awaited<ReturnType<typeof loadRouter>>;
  private loading = false;
  private scrollOrigin = { x: 0, y: 0 };
  private positioned = false;

  override disconnectedCallback() {
    this.cancelPinch();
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

  private get visibleEdges() {
    const cards = new Set(
      this.data.issues.filter((i) => !i.listId).map((i) => i.issueId),
    );
    return this.data.edges.filter(
      (e) => cards.has(e.sourceIssueId) && cards.has(e.targetIssueId),
    );
  }

  private get usedLabels() {
    const ids = new Set(this.visibleEdges.map((e) => e.labelId));
    return this.data.labels.filter((l) => ids.has(l.labelId));
  }

  // Save neighbors before a snapshot removes a focused row or disables it
  // under the fold. Native dialog focus restoration handles intact openers.
  listFallback(opener: Element) {
    const list = opener.closest<HTMLElement>(".list-frame")?.dataset.list;
    if (!list) return;

    const clip = this.clips.get(list);
    const rows = Array.from(
      clip?.querySelectorAll<HTMLButtonElement>(".list-item-button") ?? [],
    );
    const index =
      opener instanceof HTMLButtonElement ? rows.indexOf(opener) : -1;

    return () => {
      if (opener.isConnected && !opener.matches(":disabled")) return;

      const neighbors =
        index < 0
          ? []
          : [...rows.slice(index + 1), ...rows.slice(0, index).reverse()];

      const target = [
        ...neighbors,
        this.footers.get(list),
        this.headings.get(list),
      ].find((el) => el?.isConnected && !el.disabled);

      if (target) target.focus({ preventScroll: true });
      else this.focusTools();
    };
  }

  protected override willUpdate() {
    const focused = this.shadowRoot?.activeElement;
    if (focused) this.restoreAfterRender = this.listFallback(focused);

    // A change of reading direction moves titles, labels and links inside
    // cards and rows without resizing them, so nothing else redraws the minimap.
    // Box titles move to the other end of their frames, so wires reroute too.
    const rtl = this.matches(":dir(rtl)");
    if (rtl !== this.rtl) this.mapDirty = true;
    this.rtl = rtl;
  }

  protected override updated(changes: PropertyValues) {
    // The first measurement schedules a render with real card positions.
    // Only that render can start a jump or enable transitions for later moves.
    const renderedLayout = this.layout;
    if (
      changes.has("data") ||
      changes.has("schedules") ||
      changes.has("minimap") ||
      changes.has("rtl")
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
      for (const box of this.data.boxes) {
        const el = this.titleMeasures.get(box.boxId);
        if (el) this.sizes.observe(el);
      }
      for (const list of this.data.lists) {
        const clip = this.clips.get(list.listId);
        if (clip) this.sizes.observe(clip);
      }
      for (const issue of this.data.issues) {
        const row = this.rows.get(issue.issueId);
        if (row) this.sizes.observe(row);
      }

      this.resize.disconnect();
      if (this.viewport.value) this.resize.observe(this.viewport.value);
      if (this.mapSpace.value) this.resize.observe(this.mapSpace.value);
      this.measure();

      // measure() schedules a frame update. Let the rows render before
      // checking their heights, restoring focus or resolving a list link.
      if (this.data.lists.length && this.isUpdatePending) return;
    }

    this.clipRows();

    this.restoreAfterRender?.();
    this.restoreAfterRender = undefined;

    if (this.ready && renderedLayout === this.layout) {
      if (this.mapDirty) {
        this.mapDirty = false;
        this.drawMap();
      }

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
      const viewport = { width: el.clientWidth, height: el.clientHeight };
      const listId =
        kind === "list"
          ? id
          : this.data.issues.find((i) => i.issueId === id)?.listId;

      if (listId) {
        const frame = this.layout.lists.get(listId);
        if (!frame) return;

        const row = kind === "issue" ? this.rows.get(id) : null;
        if (row && !row.disabled) {
          const box = {
            x: frame.x + frame.width / 2,
            y:
              frame.y +
              this.unit * 2.5 +
              1 +
              row.offsetTop +
              row.offsetHeight / 2,
          };
          const zoom = Math.min(
            this.view.zoom,
            Math.max(1, viewport.width - 48) / row.offsetWidth,
          );
          this.move({ ...box, zoom });
        } else {
          this.move(fit(frame, viewport));
          if (kind === "issue" && !this.jump.locateOnly) {
            const tab = this.headings.get(listId);
            if (tab) this.select(id, tab);
          }
        }
      } else if (kind === "box") {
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

  private get unit() {
    return Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
  }

  private clipRows() {
    for (const issue of this.data.issues) {
      if (!issue.listId) continue;
      const row = this.rows.get(issue.issueId),
        clip = this.clips.get(issue.listId);
      if (!row || !clip) continue;

      const clipped = row.offsetTop + row.offsetHeight > clip.clientHeight;
      if (row.disabled !== clipped) row.disabled = clipped;
    }
  }

  private measure() {
    if (!this.isConnected || !this.viewport.value?.clientWidth) return;

    this.clipRows();

    const cells = this.data.issues.flatMap(
      ({ issueId, row, column, listId }) => {
        if (listId || row === null || column === null) return [];
        const el = this.cards.get(issueId);
        return {
          issueId,
          row,
          column,
          width: el?.offsetWidth ?? 0,
          height: el?.offsetHeight ?? 0,
        };
      },
    );
    if (cells.some((c) => !c.width || !c.height)) return;

    const sizes = new Map<string, Size>();
    for (const { labelId } of this.usedLabels) {
      const el = this.measures.get(labelId);
      if (el)
        sizes.set(labelId, { width: el.offsetWidth, height: el.offsetHeight });
    }
    const titleSizes = new Map<string, Size>();
    for (const { boxId } of this.data.boxes) {
      const el = this.titleMeasures.get(boxId);
      if (el)
        titleSizes.set(boxId, {
          width: el.offsetWidth,
          height: el.offsetHeight,
        });
    }

    const edges = this.visibleEdges;
    const layout = place(cells, this.data.lists, this.unit);
    const frames = boxFrames(this.data.issues, layout.boxes, this.unit);
    // A title under a list stays an obstacle: the list already holds wires
    // off it, and any part showing past the list is still avoided.
    const titles = boxTitles(frames, titleSizes, this.rtl, this.unit);
    const signature = JSON.stringify([
      Array.from(layout.boxes).sort(),
      layout.listObstacles,
      Array.from(titles).sort(),
      edges,
      Array.from(sizes).sort(),
    ]);

    if (edges.length && !this.router && !this.failed) {
      if (!this.loading) void this.load();
      return;
    }

    // Lists can swap places inside the same obstacle. Keep their new
    // destinations even when the wires can be reused.
    this.layout = layout;
    if (signature === this.signature) {
      this.updateFrames(frames);
      return;
    }
    this.signature = signature;
    const { origin, boxes } = this.layout;
    let wires: Wire[] = [];
    try {
      if (this.router && edges.length) {
        const obstacles = new Map(boxes);
        for (const [index, frame] of layout.listObstacles.entries())
          obstacles.set(`list:${index}`, frame);
        for (const [id, title] of titles) obstacles.set(`title:${id}`, title);
        wires = route(this.router, obstacles, edges, sizes);
      }
      this.failed = Boolean(edges.length && !this.router);
    } catch {
      this.failed = true;
    }
    this.wires = wires;
    if (!this.view) {
      this.view = savedView(this.data.botId) ?? { ...center(origin), zoom: 1 };
    }
    this.ready = true;
    this.updateFrames(frames);
  }

  // A new color, or a name of the same width, changes no routing input.
  private updateFrames(frames: ReadonlyMap<string, Box>) {
    this.mapDirty = true;
    const { origin, boxes } = this.layout;

    this.frames = this.data.boxes.flatMap((box) => {
      const rect = frames.get(box.boxId);
      return rect ? [{ ...box, ...rect }] : [];
    });
    this.extent = bounds(origin, [
      ...boxes.values(),
      ...this.layout.lists.values(),
      ...this.frames,
      ...this.wires.flatMap((w) =>
        w.label ? [w.bounds, w.label] : [w.bounds],
      ),
    ]);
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

    const lists: MapList[] = [];
    for (const { listId, color } of this.data.lists) {
      const frame = this.layout.lists.get(listId),
        clip = this.clips.get(listId);
      if (!frame || !clip) return;

      const rows: MapList["rows"] = [];
      for (const issue of members(this.data, listId)) {
        const row = this.rows.get(issue.issueId);
        if (!row || row.offsetTop >= clip.clientHeight) break;
        const item = row.querySelector("caffold-board-list-item")?.measure();
        if (item) rows.push({ y: row.offsetTop, ...item });
      }
      lists.push({
        ...frame,
        listId,
        color,
        rows,
        unit: this.unit,
        clipHeight: clip.clientHeight,
      });
    }

    map.draw(cards, this.wires, colors, this.frames, lists);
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
      v = this.view;
    if (!v || !el?.clientWidth || !el.clientHeight || !sheet) return;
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

    const { clientWidth, clientHeight } = el;
    el.style.setProperty("--origin-x", `${clientWidth / 2 - left * z}px`);
    el.style.setProperty("--origin-y", `${clientHeight / 2 - top * z}px`);
    el.style.setProperty("--board-zoom", String(z));

    this.scrollOrigin = { x: left, y: top };
    // WebKit truncates a restored scroll offset such as 130.99999999999997.
    el.scrollLeft = Math.round((v.x - left) * z);
    el.scrollTop = Math.round((v.y - top) * z);
    this.positioned = true;
    this.syncViewport(el, v);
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
    this.syncViewport(el, this.view);
    this.persist();
  }

  private syncViewport(el: HTMLElement, view: View) {
    // The cards scroll natively. The viewport background needs the actual
    // scroll offsets, including the browser's rounding after a zoom.
    const { scrollLeft, scrollTop } = el;
    const fitted = this.fittedView(el);
    el.style.setProperty("--scroll-x", `${scrollLeft}px`);
    el.style.setProperty("--scroll-y", `${scrollTop}px`);

    this.map.value?.follow(view);
    this.zoomChanged(
      view.zoom,
      selectedPreset(view, this.layout.origin, fitted),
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
    if (card.closest(".list-frame")) {
      this.pan({ x: 0, y: rect.top + rect.height / 2 - cover.bottom - 8 });
      return;
    }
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

  private wheel(event: WheelEvent) {
    this.cancelJump();
    const el = this.viewport.value;
    if (!event.ctrlKey || !el || !this.view) return;

    // Chromium delivers trackpad magnification as Ctrl+wheel in pixels.
    event.preventDefault();
    if (this.pinch) return;
    const offset = this.offsetFromCenter(el, event.clientX, event.clientY);
    const ratio = Math.exp(-event.deltaY / 100);
    this.move(
      pinchView(this.view, offset, offset, ratio, this.fittedView(el).zoom),
    );
  }

  // Idle -> touch or trackpad on start. A new start resets the anchor.
  // Touch wins if WebKit sends both. Only the owner can move or end it.
  // Losing the pair, suspension and disconnection also return to idle.
  private trackPinch(event: PinchEvent) {
    const el = this.viewport.value;
    if (!el || !this.view) return;
    const input = "touches" in event ? "touch" : "trackpad";
    const active = this.pinch;
    if (input === "trackpad" && active?.input === "touch") {
      event.preventDefault();
      return;
    }

    const start = event.type === "touchstart" || event.type === "gesturestart";
    if (!start && active?.input !== input) return;
    const contact = pinchContact(event, el);
    if (!contact) {
      if (active?.input === input && event.cancelable) event.preventDefault();
      this.cancelPinch();
      return;
    }

    if (event.cancelable) event.preventDefault();
    const { x, y, distance } = contact;
    const offset = this.offsetFromCenter(el, x, y);
    if (start) {
      this.cancelJump();
      this.cancelPress();
      this.endDrag();
      this.pinch = { input, view: this.view, offset, distance };
    } else if (active) {
      this.move(
        pinchView(
          active.view,
          active.offset,
          offset,
          distance / active.distance,
          this.fittedView(el).zoom,
        ),
      );
    }
  }

  cancelPinch() {
    this.pinch = undefined;
  }

  private offsetFromCenter(el: HTMLElement, x: number, y: number): Point {
    const rect = el.getBoundingClientRect();
    return {
      x: x - rect.left - el.clientWidth / 2,
      y: y - rect.top - el.clientHeight / 2,
    };
  }

  override render() {
    const data = this.data;
    const cards = data.issues
      .filter((issue) => !issue.listId)
      .sort((a, b) => a.issueId.localeCompare(b.issueId));

    return html`
      <div
        class="viewport"
        dir="ltr"
        ${drawn(this.viewport)}
        ${this.surfaces.surface({ id: "canvas", axes: ["horizontal", "vertical"] })}
        @scroll=${this.scrolled}
        @pointerdown=${this.cancelJump}
        @wheel=${this.wheel}
        @touchstart=${this.trackPinch}
        @touchmove=${this.trackPinch}
        @touchend=${this.trackPinch}
        @touchcancel=${this.trackPinch}
        @gesturestart=${this.trackPinch}
        @gesturechange=${this.trackPinch}
        @gestureend=${this.trackPinch}
        @keydown=${this.cancelJump}
        @keyup=${this.revealAfterTab}
      >
        <div
          class="sheet"
          ${drawn(this.sheet)}
          ?data-ready=${this.ready}
          ?data-moving=${this.positioned}
        >
          <div class="world" dir=${this.rtl ? "rtl" : "ltr"}>
            ${repeat(
              this.frames,
              (frame) => frame.boxId,
              (frame) => this.frame(frame),
            )}
            ${repeat(
              data.lists,
              (list) => list.listId,
              (list) => this.list(list),
            )}
            <svg aria-hidden="true" width="1" height="1">
              ${repeat(
                this.wires,
                (wire) => wire.key,
                (wire) => svg`
                  <g class="edge">
                    <path class="wire" d=${wire.d} />
                    <path d="M -1 0 L -9 -4 L -8 0 L -9 4 Z" transform=${wire.arrow} />
                  </g>
                `,
              )}
            </svg>
            ${repeat(
              cards,
              (card) => card.issueId,
              (card) => this.card(card),
            )}
            ${repeat(
              this.usedLabels,
              (label) => label.labelId,
              (label) => html`
                <span
                  class="measurement edge-label"
                  aria-hidden="true"
                  ${drawn(this.measures.of(label.labelId))}
                >${this.badge(label)}</span>
              `,
            )}
            ${repeat(
              data.boxes,
              (box) => box.boxId,
              (box) => html`
                <span
                  class="measurement tab"
                  aria-hidden="true"
                  ${drawn(this.titleMeasures.of(box.boxId))}
                ><bdi>${box.name}</bdi></span>
              `,
            )}
            ${repeat(
              this.wires,
              (wire) => wire.key,
              (wire) => {
                const label = data.labels.find(
                  (l) => l.labelId === wire.labelId,
                );
                if (!wire.label || !label) return nothing;

                return html`
                  <span
                    class="edge edge-label"
                    aria-hidden="true"
                    style=${translate(wire.label)}
                    title=${label.name}
                  >${this.badge(label)}</span>
                `;
              },
            )}
          </div>
        </div>
      </div>
      <div class="overlay">
        ${
          this.failed && this.visibleEdges.length
            ? html`<span class="error" role="alert">${message(copy.lines)}</span>`
            : nothing
        }
        ${
          this.minimap
            ? html`
              <div class="map-space" ${drawn(this.mapSpace)}>
                <caffold-board-minimap
                  ${drawn(this.map)}
                  @caffold:minimap-start=${this.cancelJump}
                  @caffold:minimap-move=${this.mapMove}
                ></caffold-board-minimap>
              </div>
            `
            : nothing
        }
      </div>
    `;
  }

  private badge(label: BoardLabel) {
    return html`
      <span
        class="badge"
        data-color=${label.color}
        style=${labelColors(label.color)}
      ><bdi>${label.name}</bdi></span>
    `;
  }

  private frame(frame: BoardBox & Box) {
    const style = `${translate(frame)};width:${frame.width}px;height:${frame.height}px;${boxColor(frame.color)}`;

    // The title sits at the box's reading start. An interior list's edges
    // shift when it shares a gap, so this compares each joined run's outer edges.
    const start = (box: Box) => (this.rtl ? -box.x - box.width : box.x);
    const covered = this.layout.listObstacles.some(
      (list) =>
        list.y === frame.y &&
        start(list) <= start(frame) &&
        start(frame) < start(list) + list.width,
    );

    return html`
      <div class="frame" ?data-covered=${covered} style=${style}>
        <button
          type="button"
          class="tab"
          data-box=${frame.boxId}
          title=${frame.name}
          ${this.hints.button({
            id: `box:${frame.boxId}`,
            label: frame.name,
            when: !covered,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            clipRoots: () => [this.viewport.value],
          })}
          @pointerdown=${this.startPress}
          @pointermove=${this.trackPress}
          @pointerup=${this.trackPress}
          @pointercancel=${this.cancelPress}
          @click=${this.chooseBox}
        ><bdi>${frame.name}</bdi></button>
      </div>
    `;
  }

  private list(list: BoardList) {
    const { listId, color, name } = list;
    const frame = this.layout.lists.get(listId);
    const style = frame
      ? `${translate(frame)};width:${frame.width}px;height:${frame.height}px;${boxColor(color)}`
      : "visibility:hidden";

    const rows = members(this.data, listId);
    const label = rows.length
      ? message(copy.all, { count: rows.length })
      : message(copy.zero);

    return html`
      <div
        class="frame list-frame"
        ?data-joined-left=${frame?.joinedLeft}
        ?data-joined-right=${frame?.joinedRight}
        style=${style}
        data-list=${listId}
        @pointerdown=${this.startDrag}
        @pointermove=${this.dragList}
        @pointercancel=${this.endDrag}
        @pointerup=${this.dragList}
        @lostpointercapture=${this.releaseDrag}
      >
        <button
          class="tab"
          type="button"
          title=${name}
          ${drawn(this.headings.of(listId))}
          ${this.hints.button({
            id: `list:${listId}`,
            label: name,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
            clipRoots: () => [this.viewport.value],
          })}
          @click=${(event: MouseEvent) => {
            if (this.activate(event)) this.locateList(listId);
          }}
        ><bdi>${name}</bdi></button>

        <div class="list-body">
          <div class="items" ${drawn(this.clips.of(listId))}>
            ${
              rows.length
                ? repeat(
                    rows,
                    (issue) => issue.issueId,
                    (issue) => this.listItemButton(issue, listId),
                  )
                : html`<span class="no-members">${emptyListMessage()}</span>`
            }
          </div>
          <button
            class="footer"
            type="button"
            ?disabled=${!rows.length}
            aria-label=${`${name} · ${label}`}
            aria-haspopup="dialog"
            ${drawn(this.footers.of(listId))}
            ${this.hints.button({
              id: `all:${listId}`,
              label,
              action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
              anchor: () => this.footerLabels.get(listId),
              clipRoots: () => [this.viewport.value],
            })}
            @click=${(event: MouseEvent) => {
              if (this.activate(event))
                this.showList(listId, event.currentTarget as HTMLElement);
            }}
          >
            <span ${drawn(this.footerLabels.of(listId))}>
              ${label}${rows.length ? inlineIcon("ChevronRight", "", "next") : nothing}
            </span>
          </button>
        </div>
      </div>
    `;
  }

  private listItemButton(issue: BoardIssue, listId: string) {
    const id = issue.issueId;

    return html`
      <button
        type="button"
        class="list-item-button"
        data-issue=${id}
        aria-haspopup="dialog"
        ${drawn(this.rows.of(id))}
        ${this.hints.button({
          id: `issue:${id}`,
          label: issue.title,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          clipRoots: () => [this.viewport.value, this.clips.get(listId)],
        })}
        @click=${(event: MouseEvent) => {
          if (this.activate(event))
            this.select(id, event.currentTarget as HTMLElement);
        }}
      >
        <caffold-board-list-item
          .issue=${issue}
          .board=${this.data}
          .schedules=${this.schedules}
        ></caffold-board-list-item>
      </button>
    `;
  }

  private startDrag(e: PointerEvent) {
    const el = this.viewport.value;
    if (!el || !e.isPrimary || e.button !== 0) return;
    const target =
      (e.target as Element).closest("button") ?? (e.currentTarget as Element);
    target.setPointerCapture(e.pointerId);

    this.drag = {
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      left: el.scrollLeft,
      top: el.scrollTop,
      moved: false,
    };
  }

  private dragList(e: PointerEvent) {
    const d = this.drag,
      el = this.viewport.value;
    if (!el || d?.pointer !== e.pointerId) return;

    const x = d.x - e.clientX,
      y = d.y - e.clientY;
    if (Math.hypot(x, y) > 4) d.moved = true;
    if (d.moved && e.pointerType === "mouse")
      el.scrollTo(d.left + x, d.top + y);
  }

  private releaseDrag(e: PointerEvent) {
    if (e.buttons) this.endDrag();
  }

  private endDrag() {
    this.drag = undefined;
  }

  private activate(e: MouseEvent) {
    const click = !e.detail || this.drag?.moved === false;
    this.endDrag();
    return click;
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

  private card(issue: BoardIssue) {
    const { issueId, title } = issue;
    const task = this.data.tasks.find((item) => item.taskId === issue.taskId);
    const schedules = this.schedules.filter((item) => item.issueId === issueId);
    const tags = this.data.labels.filter((label) =>
      issue.labelIds.includes(label.labelId),
    );
    const box = this.layout.boxes.get(issueId);

    const taskLink = task
      ? html`
        <span class="link">
          ${inlineIcon("ListTodo", "", "small")}
          <bdi>${task.title}</bdi>
          <caffold-board-task-state .task=${task}></caffold-board-task-state>
        </span>
      `
      : nothing;
    const scheduleLinks = schedules.map(
      (schedule) => html`
        <span class="link schedule">
          ${inlineIcon("CalendarClock", "", "small")}
          <bdi>${schedule.name}</bdi>
        </span>
      `,
    );

    return html`
      <button
        type="button"
        class="card"
        data-issue=${issueId}
        ${drawn(this.cards.of(issueId))}
        ${this.hints.button({
          id: `issue:${issueId}`,
          label: title,
          action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          clipRoots: () => [this.viewport.value],
        })}
        style=${box ? translate(box) : "visibility:hidden"}
        aria-haspopup="dialog"
        @click=${(event: Event) => this.select(issueId, event.currentTarget as HTMLElement)}
      >
        <strong><bdi>${title}</bdi></strong>
        ${tags.length ? html`<span class="badges">${tags.map(this.badge)}</span>` : nothing}
        ${
          task || schedules.length
            ? html`<span class="links">${taskLink}${scheduleLinks}</span>`
            : nothing
        }
      </button>
    `;
  }
}

function pinchContact(event: PinchEvent, viewport: HTMLElement) {
  if (!("touches" in event)) {
    if (event.type === "gestureend" || !(event.scale > 0)) return null;
    return { x: event.clientX, y: event.clientY, distance: event.scale };
  }

  if (event.type === "touchend" || event.type === "touchcancel") return null;
  if (event.touches.length !== 2) return null;
  const [a, b] = event.touches;
  // Touch lists span the whole document, including the minimap and dialogs.
  if (
    !containsAcrossShadowRoots(viewport, a.target as Node) ||
    !containsAcrossShadowRoots(viewport, b.target as Node)
  )
    return null;

  const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  if (!distance) return null;
  return {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    distance,
  };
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
