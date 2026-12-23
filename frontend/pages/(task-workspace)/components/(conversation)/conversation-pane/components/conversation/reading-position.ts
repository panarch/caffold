export type ConversationUpdateKind =
  | "bottom"
  | "live"
  | "prepend"
  | "preserve"
  | null;

interface ReadingPlace {
  top: number;
  atBottom: boolean;
  anchor: { key: string; eventId?: string; offset: number } | null;
}

interface ReadingSurface {
  scroller: HTMLElement;
  column: HTMLElement;
  list: HTMLElement;
}

interface ReadingHost {
  surface(): ReadingSurface | null;
  replacement(key: string, eventId?: string): string | null;
  markdownLoading(): boolean;
  resized(records: ResizeObserverEntry[]): void;
  refresh(): void;
  estimatedAnchor(y: number): ReadingPlace["anchor"];
}

interface DisclosureAnchor {
  offset: number;
  open: boolean;
  read(): { open: boolean; top: number | null } | null;
  frame: number;
}

// These effects belong to one appearance of a Task, even when the next Task
// uses exactly the same elements.
interface ReadingView extends ReadingSurface {
  taskId: string;
  observer: ResizeObserver | null;
  observed: Set<Element>;
  refresh: number | null;
  disclosure: DisclosureAnchor | null;
  placedTop: number | null;
}

type ReadingState =
  | { phase: "inactive"; view: null }
  | { phase: "reading"; view: ReadingView }
  | {
      phase: "awaiting-markdown";
      view: ReadingView;
      place: ReadingPlace;
    };

type ReadingEvent =
  | { type: "show"; taskId: string; surface: ReadingSurface }
  | { type: "hold-markdown"; place: ReadingPlace }
  | { type: "settle" }
  | { type: "leave" };

/** Keeps a Task's visible event, or its bottom, through changes to the transcript. */
export class ConversationReadingPosition {
  private pendingDraw: symbol | null = null;
  private readonly places = new Map<string, ReadingPlace>();
  private state: ReadingState = { phase: "inactive", view: null };

  constructor(private readonly host: ReadingHost) {}

  hasPlace(taskId: string) {
    return this.places.has(taskId);
  }

  // Keep the visible event when reading back. At the end, CSS follows growth.
  async redraw(
    taskId: string | null,
    kind: ConversationUpdateKind,
    draw: (
      followingLive: boolean,
      place: ReadingPlace | null,
    ) => undefined | Promise<unknown>,
  ) {
    const oldView = this.state.view;
    const sameTask = oldView?.taskId === taskId;
    const onScreen = sameTask ? this.remember() : null;
    if (oldView && !sameTask) this.suspend();
    const previous =
      onScreen ?? (taskId ? this.places.get(taskId) : null) ?? null;

    const token = Symbol();
    this.pendingDraw = token;
    try {
      const update = draw(
        kind === "live" && onScreen?.atBottom === true,
        kind === "bottom" ? null : previous,
      );
      if (update) await update;
      if (!taskId || this.pendingDraw !== token) return;
    } finally {
      if (this.pendingDraw === token) this.pendingDraw = null;
    }

    const surface = this.host.surface();
    if (!surface) {
      this.suspend();
      return;
    }
    if (this.state.view?.column !== surface.column) {
      this.suspend();
      this.transition({ type: "show", taskId, surface });
    }
    const view = this.state.view;
    if (!view) return;
    if (view.observer) {
      const rows = new Set(Array.from(view.list.children));
      for (const row of view.observed)
        if (!rows.has(row)) view.observer.unobserve(row);
      for (const row of rows)
        if (!view.observed.has(row)) view.observer.observe(row);
      view.observed = rows;
    }

    if (
      previous &&
      !previous.atBottom &&
      kind !== "bottom" &&
      this.host.markdownLoading()
    ) {
      this.transition({ type: "hold-markdown", place: previous });
    } else {
      this.transition({ type: "settle" });
    }

    if (!this.restoreDisclosure(view)) this.restore(view, previous, kind);
    this.remember();
  }

  suspend() {
    this.pendingDraw = null;
    this.transition({ type: "leave" });
  }

  toBottom() {
    const { view } = this.state;
    if (!view) return;
    this.transition({ type: "settle" });
    placeScroll(view, 0);
    this.remember();
  }

  scrolled() {
    const { view } = this.state;
    if (!view?.scroller.clientHeight) return;
    if (
      this.state.phase === "awaiting-markdown" &&
      view.placedTop !== null &&
      Math.abs(view.scroller.scrollTop - view.placedTop) >= 1
    ) {
      this.transition({ type: "settle" });
    }
    this.remember();
  }

  viewportResized() {
    const { view } = this.state;
    if (!view?.scroller.clientHeight) return;
    const previous =
      this.state.phase === "awaiting-markdown"
        ? this.state.place
        : this.places.get(view.taskId);
    if (!previous) return;
    if (!this.restoreDisclosure(view) && !previous.atBottom) {
      this.restoreAnchor(view, previous);
    }
    this.remember();
  }

  markdownRendered() {
    this.viewportResized();
    if (
      this.state.phase === "awaiting-markdown" &&
      !this.host.markdownLoading()
    ) {
      this.transition({ type: "settle" });
      this.remember();
    }
  }

  holdDisclosure(
    top: number | null,
    open: boolean,
    read: DisclosureAnchor["read"],
  ) {
    const { view } = this.state;
    if (!view || top === null || !Number.isFinite(top)) return;
    clearDisclosure(view);
    const offset = top - view.scroller.getBoundingClientRect().top;
    const frame = window.requestAnimationFrame(() => {
      if (
        this.state.view === view &&
        view.disclosure === anchor &&
        this.restoreDisclosure(view)
      ) {
        this.remember();
      }
    });
    const anchor = { open, read, offset, frame };
    view.disclosure = anchor;
  }

  private transition(event: ReadingEvent) {
    const state = this.state;
    switch (event.type) {
      case "show": {
        if (state.phase !== "inactive") return;
        const view: ReadingView = {
          ...event.surface,
          taskId: event.taskId,
          observer: null,
          observed: new Set(),
          refresh: null,
          disclosure: null,
          placedTop: null,
        };
        this.state = { phase: "reading", view };
        if (typeof ResizeObserver !== "undefined") {
          view.observer = new ResizeObserver((records) => {
            if (this.state.view !== view || !view.scroller.clientHeight) return;
            this.viewportResized();
            this.host.resized(records);
            // A new range changes the observed column. Commit it outside
            // resize delivery and use the latest viewport, even after a jump.
            if (view.refresh === null) {
              view.refresh = window.requestAnimationFrame(() => {
                view.refresh = null;
                if (this.state.view === view) this.host.refresh();
              });
            }
          });
          view.observer.observe(view.column);
          view.observer.observe(view.scroller);
        }
        return;
      }
      case "hold-markdown":
        if (state.view) {
          this.state = {
            phase: "awaiting-markdown",
            view: state.view,
            place: event.place,
          };
        }
        return;
      case "settle":
        if (state.phase === "awaiting-markdown") {
          this.state = { phase: "reading", view: state.view };
        }
        return;
      case "leave":
        if (!state.view) return;
        this.remember();
        this.state = { phase: "inactive", view: null };
        state.view.observer?.disconnect();
        if (state.view.refresh !== null)
          window.cancelAnimationFrame(state.view.refresh);
        clearDisclosure(state.view);
    }
  }

  private remember() {
    const { view } = this.state;
    if (!view) return null;
    const place =
      this.state.phase === "awaiting-markdown"
        ? this.state.place
        : capture(view, this.places.get(view.taskId)?.anchor, this.host);
    if (place) {
      const previous = this.places.get(view.taskId)?.anchor;
      // The browser can round a scroll we placed. Keep the requested offset
      // so its rounding error does not accumulate across live updates.
      if (
        place.anchor &&
        previous?.key === place.anchor.key &&
        view.placedTop === place.top &&
        Math.abs(place.anchor.offset - previous.offset) < 1
      ) {
        place.anchor.offset = previous.offset;
      }
      view.scroller.toggleAttribute("data-reading-history", !place.atBottom);
      this.places.set(view.taskId, place);
    }
    return place;
  }

  private restore(
    view: ReadingView,
    previous: ReadingPlace | null,
    kind: ConversationUpdateKind,
  ) {
    if (!previous || kind === "bottom" || previous.atBottom) {
      placeScroll(view, 0);
    } else if (!this.restoreAnchor(view, previous)) {
      // With a bottom origin, prepending history leaves this offset intact.
      placeScroll(view, previous.top);
    }
  }

  private restoreAnchor(view: ReadingView, place: ReadingPlace | undefined) {
    const anchor = place?.anchor;
    if (!anchor) return false;
    const rows = eventRows(view.list);
    const same = rows.find(
      (row) =>
        (row.dataset.conversationEntryKey ?? row.dataset.eventId) ===
        anchor.key,
    );
    const replacement = same
      ? null
      : this.host.replacement(anchor.key, anchor.eventId);
    const row =
      same ??
      rows.find((row) => row.dataset.conversationEntryKey === replacement);
    if (!row) return false;
    align(
      view,
      row.getBoundingClientRect().top,
      same ? anchor.offset : Math.max(0, anchor.offset),
    );
    return true;
  }

  private restoreDisclosure(view: ReadingView) {
    const anchor = view.disclosure;
    // A child can finish Markdown before the rest of the rows have rendered.
    // Leave the pressed button's position for the draw that owns the new rows.
    if (!anchor || this.pendingDraw) return false;
    const disclosure = anchor.read();
    if (disclosure && disclosure.open !== anchor.open) return false;
    clearDisclosure(view);
    if (disclosure?.top == null || !Number.isFinite(disclosure.top)) {
      return false;
    }
    // The reader chose a new place even if earlier Markdown is still loading.
    this.transition({ type: "settle" });
    align(view, disclosure.top, anchor.offset);
    return true;
  }
}

function capture(
  view: ReadingView,
  previous: ReadingPlace["anchor"] | undefined,
  host: ReadingHost,
): ReadingPlace | null {
  const { scroller } = view;
  if (!scroller.clientHeight) return null;
  const top = scroller.scrollTop;
  if (top >= -1) return { top, atBottom: true, anchor: null };
  const viewport = scroller.getBoundingClientRect();
  const rows = eventRows(view.list);
  // Newly prepended material may now be visible just above the old anchor.
  // Retain the original row through subsequent layout of the new material.
  if (previous && view.placedTop === top) {
    const retained = rows.find(
      (row) => row.dataset.conversationEntryKey === previous.key,
    );
    if (
      retained &&
      Math.abs(
        retained.getBoundingClientRect().top - viewport.top - previous.offset,
      ) < 1
    )
      return { top, atBottom: false, anchor: previous };
  }
  const row =
    rows.find((entry) => {
      const { top } = entry.getBoundingClientRect();
      return top >= viewport.top + 1 && top < viewport.bottom - 1;
    }) ??
    rows.find((entry) => {
      const rect = entry.getBoundingClientRect();
      return rect.bottom > viewport.top + 1 && rect.top < viewport.bottom;
    });
  const key = row?.dataset.conversationEntryKey ?? row?.dataset.eventId;
  return {
    top,
    atBottom: false,
    anchor:
      row && key
        ? {
            key,
            eventId: row.dataset.eventId,
            offset: row.getBoundingClientRect().top - viewport.top,
          }
        : // A large scrollbar jump can land entirely inside reserved space.
          host.estimatedAnchor(
            viewport.top - view.list.getBoundingClientRect().top,
          ),
  };
}

function eventRows(list: HTMLElement) {
  return Array.from(list.children).filter(
    (row): row is HTMLElement =>
      row instanceof HTMLElement &&
      Boolean(row.dataset.conversationEntryKey ?? row.dataset.eventId),
  );
}

function align(view: ReadingView, top: number, offset: number) {
  placeScroll(
    view,
    view.scroller.scrollTop +
      top -
      view.scroller.getBoundingClientRect().top -
      offset,
  );
}

function clearDisclosure(view: ReadingView) {
  if (view.disclosure) {
    window.cancelAnimationFrame(view.disclosure.frame);
    view.disclosure = null;
  }
}

function placeScroll(view: ReadingView, top: number) {
  const { scroller } = view;
  if (Math.abs(scroller.scrollTop - top) >= 0.5) scroller.scrollTop = top;
  view.placedTop = scroller.scrollTop;
}
