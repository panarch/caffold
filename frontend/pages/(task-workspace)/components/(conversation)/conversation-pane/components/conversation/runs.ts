import type { TaskEvent } from "#app/api.js";
import {
  eventIdentityKey,
  isTargetedAutomaticApproval,
  type TargetedAutomaticApproval,
} from "#app/pages/(task-workspace)/task-events.js";

export type RunKind = "command" | "tool-call";

type RunSegment =
  | { kind: RunKind; group: TaskEvent[]; event?: undefined }
  | { event: TaskEvent; kind?: undefined; group?: undefined };

// Consecutive commands or tool calls share a row from the moment the second
// starts in a live turn. In history only finished items join the group.
// Empty thinking folds in without counting toward the minimum group size.
export function groupRuns(
  events: TaskEvent[],
  {
    includeInProgress = false,
    isShown = () => true,
  }: {
    includeInProgress?: boolean;
    isShown?: (event: TaskEvent) => boolean;
  } = {},
): RunSegment[] {
  const segments: RunSegment[] = [];
  let run: TaskEvent[] = [];
  let runKind: RunKind | null = null;
  let count = 0;

  const closeRun = () => {
    if (runKind && count >= SMALLEST_RUN_GROUP) {
      segments.push({ kind: runKind, group: run });
    } else {
      segments.push(...run.map((event) => ({ event })));
    }
    run = [];
    runKind = null;
    count = 0;
  };

  for (const event of events) {
    const kind = eventRunKind(event);
    const status = kind ? runStatus(event) : "";
    if (
      kind &&
      (isFinishedStatus(status) ||
        (includeInProgress && status === "inProgress"))
    ) {
      if (runKind && runKind !== kind) {
        closeRun();
      }
      runKind = kind;
      count++;
      run.push(event);
      continue;
    }
    if (isEmptyReasoning(event)) {
      run.push(event);
      continue;
    }
    if (isShown(event)) {
      closeRun();
    }
    segments.push({ event });
  }
  closeRun();
  return segments;
}

// A group is known by its first command or tool call, which stays first
// however many later join it.
export function runGroupIdentity(kind: RunKind, events: TaskEvent[]) {
  const first =
    events.find((event) => eventRunKind(event) === kind) ?? events[0];
  return `${kind}-group:${eventIdentityKey(first) || `${first?.id ?? ""}`}`;
}

export function isCommandEvent(event: TaskEvent | null | undefined) {
  return event?.type === "command_execution";
}

// The request may be off the page and two attempts may have identical text.
export function isApprovalForCommand(
  event: TaskEvent,
  command: TaskEvent,
): event is TargetedAutomaticApproval {
  if (!isTargetedAutomaticApproval(event)) return false;

  const { turnId, targetItemId } = event.payload;
  return (
    event.taskId === command.taskId &&
    turnId !== null &&
    turnId === command.payload?.turnId &&
    targetItemId === command.payload.itemId
  );
}

// Rows, dialogs and totals agree on the outcome. Only a completed command's
// exit code can change its reported status.
export function runStatus(event: TaskEvent | null | undefined) {
  const payload = event?.payload ?? {};
  const status = `${payload.status ?? ""}`.trim();
  const exitCode = payload.exitCode;
  if (
    isCommandEvent(event) &&
    status === "completed" &&
    typeof exitCode === "number" &&
    Number.isFinite(exitCode) &&
    exitCode !== 0
  ) {
    return "failed";
  }
  return status;
}

export function isFinishedStatus(status: string) {
  return FINISHED_STATUSES.includes(status);
}

function eventRunKind(event: TaskEvent): RunKind | null {
  if (isCommandEvent(event)) {
    return "command";
  }
  if (event.type === "tool_call") {
    return "tool-call";
  }
  return null;
}

function isEmptyReasoning(event: TaskEvent) {
  if (event.type !== "reasoning") {
    return false;
  }
  const payload = event.payload ?? {};
  return ![
    ...(Array.isArray(payload.summary) ? payload.summary : []),
    ...(Array.isArray(payload.content) ? payload.content : []),
  ].some((text) => `${text ?? ""}`.trim());
}

const SMALLEST_RUN_GROUP = 2;
const FINISHED_STATUSES = ["completed", "failed", "declined"];
