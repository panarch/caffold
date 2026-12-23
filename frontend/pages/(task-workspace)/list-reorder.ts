export interface OrderMove<Mode extends string> {
  mode: Mode;
  id: string;
  beforeId: string | null;
}

// While saving, each new list shows the move over the order it brought.
// While refreshing, the server's order stands. Both phases hold the handles.
type State<Mode extends string> =
  | { node: "idle" }
  | { node: "saving" | "refreshing"; move: OrderMove<Mode> };
type Event = "move" | "saved" | "refused" | "refreshed";
type Node = State<string>["node"];
const EDGES: Record<Node, Partial<Record<Event, Node>>> = {
  idle: { move: "saving" },
  saving: { saved: "refreshing", refused: "refreshing" },
  refreshing: { refreshed: "idle" },
};

interface ReorderHost<Mode extends string> {
  refresh(): Promise<unknown>;
  showOrder(mode: Mode, failedTitle: string | null): void;
  finished(move: OrderMove<Mode>, groupId: string, saved: boolean): void;
}

export interface OriginalOrder {
  groupId: string;
  subjectTitle: string;
  ids: string[];
}

/** One local move, from the person's gesture through the fresh list read. */
export abstract class ListReorder<Mode extends string> {
  private state: State<Mode> = { node: "idle" };

  constructor(private readonly list: ReorderHost<Mode>) {}

  protected abstract apply(move: OrderMove<Mode>): OriginalOrder | null;
  protected abstract restore(
    move: OrderMove<Mode>,
    original: OriginalOrder,
  ): void;
  protected abstract save(move: OrderMove<Mode>): Promise<unknown>;

  get pending() {
    return this.state.node !== "idle";
  }

  reapply() {
    if (this.state.node === "saving") this.apply(this.state.move);
  }

  protected async request(move: OrderMove<Mode>) {
    if (this.pending) return false;
    const original = this.apply(move);
    if (!original) return false;
    this.transition("move", move);
    this.list.showOrder(move.mode, null);

    let saved = false;
    try {
      await this.save(move);
      saved = true;
    } catch {
      // A refused move restores the surviving rows before the fresh read.
    }

    if (!this.transition(saved ? "saved" : "refused", move)) return false;
    try {
      if (!saved) {
        this.restore(move, original);
        this.list.showOrder(move.mode, original.subjectTitle);
      }
      await this.list.refresh();
      return saved;
    } finally {
      if (this.transition("refreshed", move)) {
        this.list.finished(move, original.groupId, saved);
      }
    }
  }

  private transition(event: Event, move: OrderMove<Mode>) {
    const state = this.state;
    const next = EDGES[state.node][event];
    if (!next || (state.node !== "idle" && state.move !== move)) return false;
    this.state = next === "idle" ? { node: next } : { node: next, move };
    return true;
  }
}

export function movedBefore<T>(
  items: T[],
  identify: (item: T) => string,
  { id, beforeId }: OrderMove<string>,
) {
  const original = items.map(identify);
  const from = original.indexOf(id);
  const before = beforeId ? original.indexOf(beforeId) : items.length;
  if (from < 0 || before < 0 || from === before || from + 1 === before) {
    return null;
  }
  const order = [...items];
  const [item] = order.splice(from, 1);
  order.splice(before > from ? before - 1 : before, 0, item);
  return { item, order, original };
}

export function restoredOrder<T>(
  items: T[],
  identify: (item: T) => string,
  ids: string[],
) {
  const positions = new Map(ids.map((id, index) => [id, index]));
  const position = (item: T) =>
    positions.get(identify(item)) ?? Number.MAX_SAFE_INTEGER;
  return [...items].sort((left, right) => position(left) - position(right));
}

// A drag near the list's top or bottom edge scrolls the list toward it.
export function autoScrollDrag(
  scroller: Element | null | undefined,
  clientY: number,
) {
  if (!scroller) {
    return;
  }
  const bounds = scroller.getBoundingClientRect();
  const edge = Math.min(48, bounds.height / 4);
  if (clientY < bounds.top + edge) {
    scroller.scrollBy({ top: -12 });
  } else if (clientY > bounds.bottom - edge) {
    scroller.scrollBy({ top: 12 });
  }
}

// Keep the first visible group in place when the list compacts to just
// headers or opens out to show the rows again. Both lists key their groups.
export function preserveGroupPosition(
  scroller: Element | null | undefined,
  groups: Element[],
) {
  if (!scroller) return;

  const top = scroller.getBoundingClientRect().top;
  const group =
    groups.find((item) => item.getBoundingClientRect().bottom > top) ??
    groups[0];
  if (!group) return;

  const offset = group.getBoundingClientRect().top - top;
  requestAnimationFrame(() => {
    if (!group.isConnected) return;
    const next =
      group.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += next - offset;
  });
}
