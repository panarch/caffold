import { reorderSection, reorderTask } from "#app/api.js";
import { sectionLabel } from "#app/pages/(task-workspace)/task-format.js";
import { taskIdOf } from "#app/pages/(task-workspace)/task-identity.js";
import type { ListedSection, ReorderMode } from "./components/section.js";

export interface ListMove {
  mode: Exclude<ReorderMode, "none">;
  id: string;
  beforeId: string | null;
}

// While saving, each new list shows the move over the order it brought.
// While refreshing, the server's order stands. Both phases hold the handles.
type State =
  | { node: "idle" }
  | { node: "saving" | "refreshing"; move: ListMove };
type Event = "move" | "saved" | "refused" | "refreshed";
const EDGES: Record<State["node"], Partial<Record<Event, State["node"]>>> = {
  idle: { move: "saving" },
  saving: { saved: "refreshing", refused: "refreshing" },
  refreshing: { refreshed: "idle" },
};

interface ReorderHost<Section extends ListedSection> {
  sections(): Section[];
  setSections(sections: Section[]): void;
  taskGroups(): ListedSection[];
  refresh(): Promise<unknown>;
  showOrder(mode: ListMove["mode"], failedTitle: string | null): void;
  finished(move: ListMove, groupId: string, saved: boolean): void;
}

interface OriginalOrder {
  groupId: string;
  subjectTitle: string;
  ids: string[];
}

/** One local move, from the person's gesture through the fresh list read. */
export class TaskListReorder<Section extends ListedSection> {
  private state: State = { node: "idle" };

  constructor(private readonly host: ReorderHost<Section>) {}

  get pending() {
    return this.state.node !== "idle";
  }

  moveTask(threadId: string, beforeThreadId: string | null) {
    return this.request({
      mode: "tasks",
      id: threadId,
      beforeId: beforeThreadId,
    });
  }

  moveSection(sectionId: string, beforeSectionId: string | null) {
    return this.request({
      mode: "sections",
      id: sectionId,
      beforeId: beforeSectionId,
    });
  }

  reapply() {
    if (this.state.node === "saving") this.apply(this.state.move);
  }

  private async request(move: ListMove) {
    if (this.pending) return false;
    const original = this.apply(move);
    if (!original) return false;
    this.transition("move", move);
    this.host.showOrder(move.mode, null);

    const saved = await saveMove(move);
    if (!this.transition(saved ? "saved" : "refused", move)) return false;
    try {
      if (!saved) {
        this.restore(move, original);
        this.host.showOrder(move.mode, original.subjectTitle);
      }
      await this.host.refresh();
      return saved;
    } finally {
      if (this.transition("refreshed", move)) {
        this.host.finished(move, original.groupId, saved);
      }
    }
  }

  private transition(event: Event, move: ListMove) {
    const state = this.state;
    const next = EDGES[state.node][event];
    if (!next || (state.node !== "idle" && state.move !== move)) return false;
    this.state = next === "idle" ? { node: next } : { node: next, move };
    return true;
  }

  private apply(move: ListMove): OriginalOrder | null {
    if (move.mode === "sections") {
      const changed = movedBefore(this.host.sections(), sectionId, move);
      if (!changed) return null;
      this.host.setSections(changed.order);
      return {
        groupId: move.id,
        subjectTitle: sectionLabel(changed.item.name),
        ids: changed.original,
      };
    }
    const group = this.host
      .taskGroups()
      .find((section) =>
        section.tasks.some((task) => taskIdOf(task) === move.id),
      );
    if (!group) return null;
    const changed = movedBefore(group.tasks, taskIdOf, move);
    if (!changed) return null;
    group.tasks = changed.order;
    return {
      groupId: group.id,
      subjectTitle: changed.item.title,
      ids: changed.original,
    };
  }

  // Restore the relative order of the items still here. New items keep
  // their order after them; removed items and groups stay gone.
  private restore(move: ListMove, original: OriginalOrder) {
    if (move.mode === "sections") {
      this.host.setSections(
        restoredOrder(this.host.sections(), sectionId, original.ids),
      );
      return;
    }
    const group = this.host
      .taskGroups()
      .find((section) => section.id === original.groupId);
    if (group) group.tasks = restoredOrder(group.tasks, taskIdOf, original.ids);
  }
}

async function saveMove({ mode, id, beforeId }: ListMove) {
  try {
    if (mode === "tasks") await reorderTask(id, beforeId);
    else await reorderSection(id, beforeId);
    return true;
  } catch {
    return false;
  }
}

function movedBefore<T>(
  items: T[],
  identify: (item: T) => string,
  { id, beforeId }: ListMove,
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

function restoredOrder<T>(
  items: T[],
  identify: (item: T) => string,
  ids: string[],
) {
  const positions = new Map(ids.map((id, index) => [id, index]));
  const position = (item: T) =>
    positions.get(identify(item)) ?? Number.MAX_SAFE_INTEGER;
  return [...items].sort((left, right) => position(left) - position(right));
}

function sectionId(section: ListedSection) {
  return section.id;
}
