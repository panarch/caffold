import type { TaskEvent } from "#app/api.js";
import { message } from "#app/localization.js";
import { eventIdentityKey } from "#app/pages/(task-workspace)/task-events.js";
import {
  formatDuration,
  formatStatus,
} from "#app/pages/(task-workspace)/task-format.js";
import { commandResult, isFinishedCommand } from "../../finished-runs.js";
import { copy } from "./model.locale.js";

export type CommandPresentation = ReturnType<typeof commandPresentation>;

// The one line a command shows, the same while it runs as once it ends: how
// far along it is, the command, and for a command that has ended how long it
// took and a failure's exit code.
export function commandPresentation(event: TaskEvent | null) {
  const payload = event?.payload ?? {};
  const command = `${payload.command ?? ""}`.trim();
  const rawStatus = `${payload.status ?? ""}`.trim();
  const exitCode = finiteNumber(payload.exitCode);
  const duration = finiteNumber(payload.durationMs);
  const terminal = isFinishedCommand(event);
  const result = commandResult(event);
  const status = terminal ? result : rawStatus || "unknown";
  const metadata = terminal
    ? [
        duration !== null ? formatDuration(duration) : "",
        result === "failed" && exitCode !== null
          ? message(copy.exitExitCode, { exitCode })
          : "",
      ].filter(Boolean)
    : [];

  return {
    commandKey: eventIdentityKey(event),
    // The one-line form the row shows. A command is routinely a multi-line
    // script, and engines disagree about a raw newline inside a single-line
    // box — Safari draws a missing-glyph mark where Chrome collapses it to a
    // space — so the line is made here rather than left to the renderer. What
    // this trades away is the row as a faithful copy source: selecting it
    // yields this flattened form, and the script's own whitespace survives in
    // the event, which the dialog shows.
    commandLine:
      command.replace(/\s+/g, " ") || message(copy.commandUnavailable),
    commandDirection: command ? "ltr" : "auto",
    metadata: metadata.join(" · "),
    status,
    statusLabel: STATUS_LABELS[status] ?? formatStatus(status),
    tone: terminal
      ? result === "failed"
        ? "danger"
        : "neutral"
      : rawStatus
        ? "active"
        : "neutral",
  };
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

function finiteNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
