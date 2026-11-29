import {
  ARRIVING_MS,
  type MarkdownRenderedDetail,
} from "./components/markdown.js";

export type ConversationUpdateKind =
  | "bottom"
  | "live"
  | "prepend"
  | "preserve"
  | null;

interface ReadingPlace {
  top: number;
  height: number;
  atBottom: boolean;
  anchor: { eventId: string; offset: number } | null;
}

interface ReadingSurface {
  scroller: HTMLElement;
  column: HTMLElement;
  flow: HTMLElement;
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
  placement: { top: number; atEnd: boolean } | null;
}

type ReadingState =
  | { phase: "inactive"; view: null }
  | { phase: "reading"; view: ReadingView }
  | {
      phase: "awaiting-markdown";
      view: ReadingView;
      place: ReadingPlace;
      kind: ConversationUpdateKind;
    };

type ReadingEvent =
  | { type: "show"; threadId: string; surface: ReadingSurface }
  | { type: "hold-markdown"; place: ReadingPlace; kind: ConversationUpdateKind }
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

  // Measure the old DOM before Lit updates it and restore against the finished
  // DOM. Only live growth of the same visible transcript gets a slide.
  redraw(
    threadId: string | null,
    kind: ConversationUpdateKind,
    draw: () => void,
  ) {
    const oldView = this.state.view;
    const sameTask = oldView?.threadId === threadId;
    const onScreen = sameTask ? this.remember() : null;
    if (oldView && !sameTask) this.suspend();
    const previous =
      onScreen ?? (threadId ? this.places.get(threadId) : null) ?? null;

    draw();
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
      this.transition({ type: "hold-markdown", place: previous, kind });
    } else {
      this.transition({ type: "settle" });
    }
    this.restore(view, previous, kind);
    this.restoreDisclosure(view);
    this.remember();
    if (oldView === view && kind === "live" && onScreen?.atBottom) {
      slideUpFrom(view, onScreen.top);
    }
  }

  suspend() {
    this.transition({ type: "leave" });
  }

  toBottom() {
    const { view } = this.state;
    if (!view) return;
    this.transition({ type: "settle" });
    followBottom(view, null);
    this.remember();
  }

  scrolled() {
    const { view } = this.state;
    if (!view?.scroller.clientHeight) return;
    // A queued scroll from our own placement, including a clamp after a
    // resize, still belongs to that placement. A new reader position wins
    // even if older Markdown has yet to finish.
    const placed = view.placement;
    if (
      placed &&
      Math.abs(
        view.scroller.scrollTop -
          Math.min(placed.top, maxScrollTop(view.scroller)),
      ) >= 1
    ) {
      view.placement = null;
      this.transition({ type: "settle" });
    }
    this.remember();
  }

  // Passive listeners let a reader interrupt a slide without delaying the
  // native wheel, touch, pointer or keyboard action.
  readonly takeHold = {
    handleEvent: () => {
      if (this.state.view) finishSlides(this.state.view);
    },
    passive: true,
  };

  viewportResized() {
    const { view } = this.state;
    if (!view?.scroller.clientHeight) return;
    const previous =
      this.state.phase === "awaiting-markdown"
        ? this.state.place
        : this.places.get(view.threadId);
    if (!previous) return;
    if (!this.restoreDisclosure(view)) {
      if (previous.atBottom) followBottom(view, previous.top);
      else this.restoreAnchor(view, previous);
    }
    this.remember();
  }

  markdownRendered({ before, nextScrollHeight }: MarkdownRenderedDetail) {
    const state = this.state;
    const { view } = state;
    if (!view?.scroller.clientHeight) return;
    if (state.phase === "awaiting-markdown") {
      this.restore(view, state.place, state.kind);
      if (!this.transcript.markdownLoading()) {
        this.transition({ type: "settle" });
      }
    } else if (
      before?.atBottom ||
      atPlacedEnd(view, before?.scrollTop ?? view.scroller.scrollTop)
    ) {
      followBottom(view, before?.scrollTop ?? null);
    } else if (
      !this.restoreAnchor(view, this.places.get(view.threadId)) &&
      before?.aboveViewport &&
      nextScrollHeight !== null
    ) {
      placeScroll(
        view,
        before.scrollTop + nextScrollHeight - before.scrollHeight,
      );
    }
    this.remember();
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
          placement: null,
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
            kind: event.kind,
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
        finishSlides(state.view);
    }
  }

  private remember() {
    const { view } = this.state;
    if (!view) return null;
    const place =
      this.state.phase === "awaiting-markdown"
        ? this.state.place
        : capture(view);
    if (place) this.places.set(view.threadId, place);
    return place;
  }

  private restore(
    view: ReadingView,
    previous: ReadingPlace | null,
    kind: ConversationUpdateKind,
  ) {
    if (
      !previous ||
      kind === "bottom" ||
      ((kind === "live" || kind === null) && previous.atBottom)
    ) {
      followBottom(view, previous?.top ?? null);
    } else if (!this.restoreAnchor(view, previous)) {
      const growth =
        kind === "prepend" ? view.scroller.scrollHeight - previous.height : 0;
      placeScroll(view, previous.top + growth);
    }
  }

  private restoreAnchor(view: ReadingView, place: ReadingPlace | undefined) {
    const anchor = place?.anchor;
    if (!anchor) return false;
    // A formerly separate event may now stand inside a folded run group.
    const row =
      eventRows(view.list).find(
        (entry) => entry.dataset.eventId === anchor.eventId,
      ) ?? this.transcript.groupHolding(anchor.eventId);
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
  return {
    top: scroller.scrollTop,
    height: scroller.scrollHeight,
    atBottom:
      maxScrollTop(scroller) - scroller.scrollTop <= 8 ||
      atPlacedEnd(view, scroller.scrollTop),
    anchor: row?.dataset.eventId
      ? {
          eventId: row.dataset.eventId,
          offset: row.getBoundingClientRect().top - viewport.top,
        }
      : null,
  };
}

function eventRows(list: HTMLElement) {
  return Array.from(list.children).filter(
    (row): row is HTMLElement =>
      row instanceof HTMLElement && Boolean(row.dataset.eventId),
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

function placeScroll(view: ReadingView, top: number, end = false) {
  const { scroller } = view;
  scroller.scrollTop = Math.max(0, Math.min(top, maxScrollTop(scroller)));
  view.placement = { top: scroller.scrollTop, atEnd: end };
}

function maxScrollTop(scroller: HTMLElement) {
  return Math.max(0, scroller.scrollHeight - scroller.clientHeight);
}

// Content may already have grown past the old bottom before the browser
// delivers the scroll event from our last move there.
function atPlacedEnd(view: ReadingView, top: number) {
  return (
    view.placement?.atEnd === true && Math.abs(top - view.placement.top) < 1
  );
}

function followBottom(view: ReadingView, before: number | null) {
  if (before !== null && before - view.scroller.scrollTop >= 1) {
    finishSlides(view);
  }
  placeScroll(view, maxScrollTop(view.scroller), true);
}

function slideUpFrom({ scroller, column, flow }: ReadingView, from: number) {
  const moved = scroller.scrollTop - from;
  if (
    moved <= 0 ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return;
  }
  column.toggleAttribute("data-sliding", true);
  const settle = () => {
    if (!flow.getAnimations().length) column.removeAttribute("data-sliding");
  };
  flow
    .animate(
      [{ transform: `translateY(${moved}px)` }, { transform: "translateY(0)" }],
      { duration: ARRIVING_MS, easing: "ease-out", composite: "add" },
    )
    .finished.then(settle, settle);
}

function finishSlides({ flow }: ReadingView) {
  for (const slide of flow.getAnimations()) slide.finish();
}
