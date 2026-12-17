import type { TaskEvent } from "#app/api.js";
import { message } from "#app/localization.js";
import { isCommandEvent, type RunKind, runStatus } from "../../runs.js";
import { copy } from "./model.locale.js";

// A run counts as soon as it starts. Empty thinking doesn't count.
export function runGroupPresentation(kind: RunKind, events: TaskEvent[] = []) {
  const runs =
    kind === "command"
      ? events.filter(isCommandEvent)
      : events.filter((event) => event.type === "tool_call");
  const results = runs.map(runStatus);
  const inProgress = results.includes("inProgress");
  const failed = results.filter((result) => result === "failed").length;
  const declined = results.filter((result) => result === "declined").length;
  const statusLabel = [
    inProgress && message(copy.inProgress),
    failed > 0 && message(copy.failedCount, { failed }),
    declined > 0 && message(copy.declinedCount, { declined }),
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    label:
      kind === "command"
        ? message(copy.ranLengthCommands, { length: results.length })
        : message(copy.calledLengthTools, { length: results.length }),
    inProgress,
    failed,
    declined,
    statusLabel,
  };
}
