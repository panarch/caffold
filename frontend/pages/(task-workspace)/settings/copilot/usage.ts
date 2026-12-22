import type { CopilotQuota } from "#app/api.js";
import { displayLocale, message } from "#app/localization.js";
import type { SettingsDetailRow } from "../components/detail-list.js";
import { copy } from "./usage.locale.js";

export function quotaRow(quota: CopilotQuota): SettingsDetailRow {
  let label = quota.key.replaceAll("_", " ");
  if (quota.key === "premium_interactions") {
    label =
      quota.unit === "aiCredits"
        ? message(copy.aICredits)
        : message(copy.premiumInteractions);
  } else if (quota.key === "completions") {
    label = message(copy.codeCompletions);
  } else {
    label = label.charAt(0).toUpperCase() + label.slice(1);
  }

  if (quota.unlimited)
    return { key: quota.key, label, value: message(copy.unlimited) };

  const amounts = new Intl.NumberFormat(displayLocale(), {
    maximumSignificantDigits: 15,
  });
  const unit = quota.unit && units[quota.unit];
  const used = message(copy.usedTotal, {
    used: amounts.format(quota.used),
    total: amounts.format(quota.entitlement),
  });
  const details = [
    unit && unit !== label
      ? message(copy.usedUnitUsed, { used, unit })
      : message(copy.usedUsed, { used }),
    message(copy.percentRemaining, {
      percent: amounts.format(quota.remainingPercentage),
    }),
  ];

  if (quota.resetsAt) {
    const instant = new Date(quota.resetsAt);
    if (Number.isFinite(instant.getTime())) {
      // A date-only allowance has no reset hour or timezone to convert.
      const formatter = /^\d{4}-\d{2}-\d{2}$/.test(quota.resetsAt)
        ? new Intl.DateTimeFormat(displayLocale(), {
            dateStyle: "medium",
            timeZone: "UTC",
          })
        : new Intl.DateTimeFormat(displayLocale(), {
            dateStyle: "medium",
            timeStyle: "short",
          });
      const reset = formatter.format(instant);
      details.push(
        quota.resetEstimated
          ? message(copy.estimatedResetReset, { reset })
          : message(copy.resetsReset, { reset }),
      );
    }
  }
  return { key: quota.key, label, value: details.join(" · ") };
}

const units = {
  get aiCredits() {
    return message(copy.aICredits);
  },
  requests: "requests",
  tokens: "tokens",
};
