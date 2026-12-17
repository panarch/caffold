import type { TaskEvent } from "#app/api.js";
import { message } from "#app/localization.js";
import { eventIdentityKey } from "#app/pages/(task-workspace)/task-events.js";
import {
  formatDuration,
  formatStatus,
} from "#app/pages/(task-workspace)/task-format.js";
import { runStatus } from "../../runs.js";
import { copy } from "./model.locale.js";

export type ToolCallPresentation = ReturnType<typeof toolCallPresentation>;

// The one line a tool call shows: how far along it is, the agent's name for
// the tool, and the server and duration when the agent reported them.
export function toolCallPresentation(event: TaskEvent | null) {
  const payload = event?.payload ?? {};
  const status = runStatus(event);
  const server = `${payload.server ?? ""}`.trim();
  const durationMs = payload.durationMs;
  const duration =
    typeof durationMs === "number" && Number.isFinite(durationMs)
      ? formatDuration(durationMs)
      : "";
  return {
    key: eventIdentityKey(event),
    name: `${payload.name ?? ""}`.trim() || message(copy.toolCall),
    metadata: [server, duration].filter(Boolean).join(" · "),
    status: status || "unknown",
    statusLabel: STATUS_LABELS[status] ?? formatStatus(status),
    tone: toolCallTone(status),
  };
}

function toolCallTone(status: string) {
  if (status === "inProgress") return "active";
  if (status === "failed") return "danger";
  return "neutral";
}

const STATUS_LABELS: Record<string, string> = {
  get completed() {
    return message(copy.completed);
  },
  get failed() {
    return message(copy.failed);
  },
  get declined() {
    return message(copy.declined);
  },
  get inProgress() {
    return message(copy.inProgress);
  },
};
