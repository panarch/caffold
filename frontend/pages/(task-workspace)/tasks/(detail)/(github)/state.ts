import { type LocalizedText, message } from "#app/localization.js";
import { copy } from "./state.locale.js";

const labels = new Map<string, LocalizedText>([
  ["OPEN", copy.open],
  ["CLOSED", copy.closed],
  ["MERGED", copy.merged],
  ["APPROVED", copy.approved],
  ["CHANGES_REQUESTED", copy.changesRequested],
  ["COMMENTED", copy.commented],
  ["DISMISSED", copy.dismissed],
  ["PENDING", copy.pending],
]);

export function githubStateLabel(state: string): string {
  const label = labels.get(state);
  return label ? message(label) : state;
}
