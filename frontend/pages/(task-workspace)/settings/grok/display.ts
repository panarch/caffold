import type { GrokStatus } from "#app/api.js";
import { displayLocale, message } from "#app/localization.js";
import { copy } from "./display.locale.js";

type Usage = NonNullable<GrokStatus["usage"]>;

export function usagePeriodLabel(period: Usage["period"] | null | undefined) {
  const type = period?.type;
  if (!type) {
    return message(copy.usage);
  }
  switch (type) {
    case "USAGE_PERIOD_TYPE_WEEKLY":
      return message(copy.weekly);
    case "USAGE_PERIOD_TYPE_MONTHLY":
      return message(copy.monthly);
    case "USAGE_PERIOD_TYPE_ALL_MODELS":
      return message(copy.allModels);
  }
  if (!type.startsWith("USAGE_PERIOD_TYPE_")) {
    return type;
  }
  return (
    type
      .slice("USAGE_PERIOD_TYPE_".length)
      .split("_")
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(" ") || message(copy.usage)
  );
}

/** The plan row: how much is used, and when the period lets go. */
export function usagePeriodValue(
  usage: Usage | null | undefined,
  formatReset = formatResetTime,
) {
  const percent = Number.isFinite(usage?.percent)
    ? message(copy.percentUsed, { percent: Math.round(usage?.percent ?? 0) })
    : "";
  const reset = usage?.period?.end ? formatReset(usage.period.end) : "";
  if (percent && reset) {
    return message(copy.percentResetsReset, { percent, reset });
  }
  return reset ? message(copy.resetsReset, { reset }) : percent;
}

export function onDemandValue(meter: Usage["onDemand"] | null | undefined) {
  const parts = [];
  if (Number.isFinite(meter?.used)) {
    parts.push(message(copy.usedUsed, { used: meter?.used }));
  }
  if (Number.isFinite(meter?.cap)) {
    parts.push(message(copy.capCap, { cap: meter?.cap }));
  }
  return parts.join(" · ");
}

export function prepaidValue(meter: Usage["prepaid"] | null | undefined) {
  return Number.isFinite(meter?.balance) ? String(meter?.balance) : "";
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
