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

interface Transcript {
  surface(): ReadingSurface | null;
  groupHolding(eventId: string): HTMLElement | null;
  markdownLoading(): boolean;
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
  threadId: string;
  observer: ResizeObserver | null;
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
  | { type: "show"; threadId: string; surface: ReadingSurface }
  | { type: "hold-markdown"; place: ReadingPlace }
  | { type: "settle" }
  | { type: "leave" };

/** Keeps a Task's visible event, or its bottom, through changes to the transcript. */
export class ConversationReadingPosition {
  private readonly places = new Map<string, ReadingPlace>();
  private state: ReadingState = { phase: "inactive", view: null };

  constructor(private readonly transcript: Transcript) {}

  hasPlace(threadId: string) {
    return this.places.has(threadId);
  }

  // Keep the visible event when reading back. At the end, CSS follows growth.
  redraw(
    threadId: string | null,
    kind: ConversationUpdateKind,
    draw: (followingLive: boolean) => void,
  ) {
    const oldView = this.state.view;
    const sameTask = oldView?.threadId === threadId;
    const onScreen = sameTask ? this.remember() : null;
    if (oldView && !sameTask) this.suspend();
    const previous =
      onScreen ?? (threadId ? this.places.get(threadId) : null) ?? null;

    draw(kind === "live" && onScreen?.atBottom === true);
    if (!threadId) return;
    const surface = this.transcript.surface();
    if (!surface) {
      this.suspend();
      return;
    }
    if (this.state.view?.column !== surface.column) {
      this.suspend();
      this.transition({ type: "show", threadId, surface });
    }
    const view = this.state.view;
    if (!view) return;
    if (
      previous &&
      !previous.atBottom &&
      kind !== "bottom" &&
      this.transcript.markdownLoading()
    ) {
      this.transition({ type: "hold-markdown", place: previous });
    } else {
      this.transition({ type: "settle" });
    }
    this.restore(view, previous, kind);
    this.restoreDisclosure(view);
    this.remember();
  }

  suspend() {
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
        : this.places.get(view.threadId);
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
      !this.transcript.markdownLoading()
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
          threadId: event.threadId,
          observer: null,
          disclosure: null,
          placedTop: null,
        };
        this.state = { phase: "reading", view };
        if (typeof ResizeObserver !== "undefined") {
          view.observer = new ResizeObserver(() => {
            if (this.state.view === view) this.viewportResized();
          });
          view.observer.observe(view.column);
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
        clearDisclosure(state.view);
    }
  }

  private remember() {
    const { view } = this.state;
    if (!view) return null;
    const place =
      this.state.phase === "awaiting-markdown"
        ? this.state.place
        : capture(view);
    if (place) {
      const previous = this.places.get(view.threadId)?.anchor;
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
      this.places.set(view.threadId, place);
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
    // A formerly separate event may now stand inside a folded run group.
    const row =
      eventRows(view.list).find(
        (entry) =>
          (entry.dataset.conversationEntryKey ?? entry.dataset.eventId) ===
          anchor.key,
      ) ??
      (anchor.eventId ? this.transcript.groupHolding(anchor.eventId) : null);
    if (!row) return false;
    align(view, row.getBoundingClientRect().top, anchor.offset);
    return true;
  }

  private restoreDisclosure(view: ReadingView) {
    const anchor = view.disclosure;
    if (!anchor) return false;
    const disclosure = anchor.read();
    if (disclosure && disclosure.open !== anchor.open) return false;
    clearDisclosure(view);
    if (disclosure?.top == null || !Number.isFinite(disclosure.top)) {
      return false;
    }
    align(view, disclosure.top, anchor.offset);
    return true;
  }
}

function capture(view: ReadingView): ReadingPlace | null {
  const { scroller } = view;
  if (!scroller.clientHeight) return null;
  const top = scroller.scrollTop;
  if (top >= -1) return { top, atBottom: true, anchor: null };
  const viewport = scroller.getBoundingClientRect();
  const rows = eventRows(view.list);
  const row =
    rows.find((entry) => {
      const { top } = entry.getBoundingClientRect();
      return top >= viewport.top + 1 && top < viewport.bottom - 1;
    }) ??
    rows.find(
      (entry) => entry.getBoundingClientRect().bottom > viewport.top + 1,
    );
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
        : null,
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
