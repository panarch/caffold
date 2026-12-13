import type { TaskEvent } from "#app/api.js";
import { message } from "#app/localization.js";
import {
  commandResult,
  type FinishedRunKind,
  isCommandEvent,
} from "../../finished-runs.js";
import { copy } from "./model.locale.js";

// The one line a folded group shows: how many commands ran or tools were
// called, and how many of them did not succeed, since those are what a reader
// opens the group for. The thinking folded in with them is not counted.
export function runGroupPresentation(
  kind: FinishedRunKind,
  events: TaskEvent[] = [],
) {
  const results =
    kind === "command"
      ? events.filter(isCommandEvent).map(commandResult)
      : events
          .filter((event) => event.type === "tool_call")
          .map(toolCallResult);
  const failed = results.filter((result) => result === "failed").length;
  const declined = results.filter((result) => result === "declined").length;
  return {
    label:
      kind === "command"
        ? message(copy.ranLengthCommands, { length: results.length })
        : message(copy.calledLengthTools, { length: results.length }),
    failed: failed ? message(copy.failedFailed, { failed }) : "",
    declined: declined ? message(copy.declinedDeclined, { declined }) : "",
  };
}

// A tool call has no exit code; its status alone says how it ended.
function toolCallResult(event: TaskEvent) {
  return `${event.payload?.status ?? ""}`.trim();
}
