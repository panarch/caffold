import type { ActiveTaskRecovery } from "#app/api.js";

export const TASK_NAVIGATOR_INTENT_EVENT = "caffold:task-navigator-intent";

// What the list asks of its navigator's owner.
export type ActiveTaskListIntent =
  | { type: "select-task"; threadId: string }
  | {
      type: "select-task-recovery";
      threadId: string;
      recovery: ActiveTaskRecovery;
    }
  | { type: "select-section"; sectionId: string };

// The exact archived Tasks shown to the person for confirmation.
export type ArchivedDeleteTarget =
  | { kind: "task"; title: string; threadId: string }
  | { kind: "group"; label: string; threadIds: readonly string[] };
export interface ArchivedTaskListIntent {
  type: "delete-archived-tasks";
  target: ArchivedDeleteTarget;
}

// What the navigator asks of its owner beside what its lists ask.
export type TaskNavigatorIntent =
  | { type: "open-task-switcher" }
  | { type: "new-task" };

export type TaskNavigatorIntentDetail =
  | ActiveTaskListIntent
  | ArchivedTaskListIntent
  | TaskNavigatorIntent;

declare global {
  interface HTMLElementEventMap {
    [TASK_NAVIGATOR_INTENT_EVENT]: CustomEvent<TaskNavigatorIntentDetail>;
  }
}
