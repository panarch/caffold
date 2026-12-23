import { reorderSection, reorderTask } from "#app/api.js";
import {
  ListReorder,
  movedBefore,
  type OrderMove,
  type OriginalOrder,
  restoredOrder,
} from "#app/pages/(task-workspace)/list-reorder.js";
import { sectionLabel } from "#app/pages/(task-workspace)/task-format.js";
import { taskIdOf } from "#app/pages/(task-workspace)/task-identity.js";
import type { ListedSection, ReorderMode } from "./components/section.js";

export type ListMove = OrderMove<Exclude<ReorderMode, "none">>;

interface ReorderHost<Section extends ListedSection> {
  sections(): Section[];
  setSections(sections: Section[]): void;
  taskGroups(): ListedSection[];
  refresh(): Promise<unknown>;
  showOrder(mode: ListMove["mode"], failedTitle: string | null): void;
  finished(move: ListMove, groupId: string, saved: boolean): void;
}

export class TaskListReorder<Section extends ListedSection> extends ListReorder<
  ListMove["mode"]
> {
  constructor(private readonly host: ReorderHost<Section>) {
    super(host);
  }

  moveTask(taskId: string, beforeTaskId: string | null) {
    return this.request({
      mode: "tasks",
      id: taskId,
      beforeId: beforeTaskId,
    });
  }

  moveSection(sectionId: string, beforeSectionId: string | null) {
    return this.request({
      mode: "sections",
      id: sectionId,
      beforeId: beforeSectionId,
    });
  }

  protected override save({ mode, id, beforeId }: ListMove) {
    return mode === "tasks"
      ? reorderTask(id, beforeId)
      : reorderSection(id, beforeId);
  }

  protected override apply(move: ListMove): OriginalOrder | null {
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
  protected override restore(move: ListMove, original: OriginalOrder) {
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

function sectionId(section: ListedSection) {
  return section.id;
}
