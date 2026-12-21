import type { ClaudeStatus, ClaudeUpdateOutcome } from "#app/api.js";
import { displayLocale, message } from "#app/localization.js";
import { copy } from "./display.locale.js";

type UsageWindow = NonNullable<ClaudeStatus["usage"]>["windows"][number];

export function usageWindowLabel(window: UsageWindow | null | undefined) {
  // The window names the agent reports, in the Settings page's words.
  if (window?.model) {
    return message(copy.weeklyModel, { model: window.model });
  }
  switch (window?.kind) {
    case "session":
      return message(copy.session);
    case "weekly_all":
      return message(copy.weekly);
    default:
      return window?.kind ?? "";
  }
}

/** One window as its row reads: how much is used, and when it lets go. */
export function usageWindowValue(
  window: UsageWindow | null | undefined,
  formatReset = formatResetTime,
) {
  const percent = Number.isFinite(window?.percent)
    ? message(copy.percentUsed, { percent: Math.round(window?.percent ?? 0) })
    : "";
  const reset = window?.resetsAt ? formatReset(window.resetsAt) : "";
  return reset ? message(copy.percentResetsReset, { percent, reset }) : percent;
}

function formatResetTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const sameDay = new Date().toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(displayLocale(), {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/** The runner's idle timeout as its row reads — never "0 min" for a real one. */
export function idleTimeoutValue(seconds: number) {
  if (seconds < 60) {
    return message(copy.seconds, { seconds });
  }
  return message(copy.minutesMin, { minutes: Math.round(seconds / 60) });
}

/**
 * What an update did. The server restarts the runtime after every update that
 * changed the version, so an update always says so. Without a change, Claude's
 * own last line says what its updater did.
 */
export function updateOutcomeMessage(outcome: ClaudeUpdateOutcome) {
  const installedVersion = outcome.installedVersion;
  if (outcome.status === "updated") {
    return message(copy.updatedClaudeCode, {
      previousVersion: outcome.previousVersion,
      installedVersion,
    });
  }
  const said =
    outcome.message ||
    message(copy.claudeCodeIsInstalled, { installedVersion });
  if (!outcome.restarted) {
    return said;
  }
  return `${said}\n${message(copy.claudeRuntimeRestartedSoOpenSessionsUse, { installedVersion })}`;
}
