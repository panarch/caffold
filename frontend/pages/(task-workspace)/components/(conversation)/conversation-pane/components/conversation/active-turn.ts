import type { Task, TaskEvent } from "#app/api.js";
import { message } from "#app/localization.js";
import { taskActiveFlagLabel } from "#app/pages/(task-workspace)/runtime-state.js";
import {
  contextCompactionLabel,
  formatDuration,
  waitLabel,
} from "#app/pages/(task-workspace)/task-format.js";
import { copy } from "./active-turn.locale.js";

export interface ActiveTurnPresentation {
  startedMs: number | null;
  state: string;
}

export function activeTurnPresentation(
  events: TaskEvent[] = [],
  task: Task | null = null,
): ActiveTurnPresentation {
  return {
    startedMs: activeTurnStartMs(task),
    state: activeTurnStateLabel(events, task),
  };
}

export function activeTurnDuration(
  startedMs: number | null,
  nowMs = Date.now(),
) {
  if (startedMs === null || !Number.isFinite(startedMs) || startedMs <= 0) {
    return message(copy.working);
  }
  return message(copy.workingForDuration, {
    duration: formatDuration(Math.max(0, nowMs - startedMs)),
  });
}

function activeTurnStartMs(task: Task | null) {
  const taskStartedMs = Number(task?.activeTurn?.startedAtMs);
  if (Number.isFinite(taskStartedMs) && taskStartedMs > 0) {
    return taskStartedMs;
  }
  return null;
}

function activeTurnStateLabel(events: TaskEvent[], task: Task | null) {
  const activeFlagLabel = taskActiveFlagLabel(task);
  if (activeFlagLabel) {
    return activeFlagLabel;
  }

  // The newest thing still running says what is happening now. Nothing
  // running means the agent is between pieces of work.
  const event =
    [...events]
      .reverse()
      .find((entry) => entry.payload?.status === "inProgress") ??
    [...events]
      .reverse()
      .find((entry) => WORKING_EVENT_TYPES.includes(entry.type));
  return event ? workingLabel(event) : message(copy.thinking);
}

const WORKING_EVENT_TYPES = [
  "tool_call",
  "other_work",
  "context_compaction",
  "wait",
  "reasoning",
  "plan",
  "command_execution",
  "file_change",
  "assistant_message",
];

function workingLabel(event: TaskEvent) {
  if (event.type === "command_execution") {
    return message(copy.runningCommand);
  }
  if (event.type === "file_change") {
    return message(copy.editingFiles);
  }
  if (event.type === "plan") {
    return message(copy.updatingPlan);
  }
  if (
    event.type === "context_compaction" &&
    event.payload?.status === "inProgress"
  ) {
    return `${contextCompactionLabel("inProgress")}…`;
  }
  if (event.type === "wait" && event.payload?.status === "inProgress") {
    return `${waitLabel(event.payload)}…`;
  }
  // Work Caffold has no surface for says what it is itself, in the agent's
  // own words, because Caffold has no better name for it.
  if (
    (event.type === "tool_call" || event.type === "other_work") &&
    event.payload?.status === "inProgress"
  ) {
    return `${event.payload?.name ?? message(copy.working)}…`;
  }
  return message(copy.thinking);
}
