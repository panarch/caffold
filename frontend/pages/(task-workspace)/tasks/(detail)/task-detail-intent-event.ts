import type {
  ActiveTask,
  ActiveTaskTopPlacement,
  ArchivedTask,
} from "#app/api.js";
import type { ParsedRoute } from "#app/navigation-routes.js";

export const TASK_DETAIL_INTENT_EVENT = "caffold:task-detail-intent";

// What the dialog tells the Task screen: the Task is gone, or the delete
// failed and the Task's diagnosis is now this.
export type BrokenTaskDeleteIntent =
  | { type: "task-deleted"; threadId: string }
  | { type: "broken-delete-error"; threadId: string; error: unknown };

// What a Task's or Section's Detail tells the Tasks screen.
export type TaskDetailIntent =
  | BrokenTaskDeleteIntent
  | { type: "task-archived"; task: ArchivedTask }
  | {
      type: "task-restored";
      task: ActiveTask;
      activeTopPlacement: ActiveTaskTopPlacement;
    }
  // `correction` marks a route that only refines where the person already is,
  // which replaces the history entry instead of adding one.
  | {
      type: "review-route" | "domain-route";
      route: ParsedRoute;
      correction?: boolean;
    };

declare global {
  interface HTMLElementEventMap {
    [TASK_DETAIL_INTENT_EVENT]: CustomEvent<TaskDetailIntent>;
  }
}
