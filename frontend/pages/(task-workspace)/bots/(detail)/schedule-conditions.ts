import type { BotSchedule, ScheduleDetail, ScheduleWeekday } from "#app/api.js";
import { displayLocale, isolateText, message } from "#app/localization.js";
import { copy } from "./schedule-conditions.locale.js";

const units = {
  minutely: "minute",
  hourly: "hour",
  daily: "day",
  weekly: "week",
  monthly: "month",
  yearly: "year",
};
const days: ScheduleWeekday[] = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

export type Condition = [string, string];

// Shared schedule views identify the Bot responsible for the schedule.
export function scheduleOwner(name?: string): Condition[] {
  return name ? [[message(copy.owner), name]] : [];
}

// Values come from the server's interpretation of the original rule, never
// from guessing the interval between the current time and the next run.
export function conditions(
  schedule: (BotSchedule & { nextRunAt?: string | null }) | ScheduleDetail,
  compact: boolean,
  now = new Date(),
  localZone = browserZone(),
) {
  const { recurrence: r, timeZone, startLocal, nextRunAt } = schedule;
  const locale = displayLocale();
  const number = new Intl.NumberFormat(locale, { useGrouping: false });
  const list = new Intl.ListFormat(locale, { type: "unit", style: "short" });

  const weekday = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    timeZone: "UTC",
  });
  const day = (d: ScheduleWeekday) =>
    weekday.format(Date.UTC(2024, 0, 1 + days.indexOf(d)));

  const ordinal = (n: number) =>
    n < 0 ? message(copy.fromEnd, { n: number.format(-n) }) : number.format(n);

  const rows: Condition[] = [];
  const add = (key: keyof typeof copy, value: string) =>
    rows.push([message(copy[key]), value]);

  if (!compact && "active" in schedule) {
    const status = schedule.active
      ? copy.active
      : schedule.nextScheduleId
        ? copy.replaced
        : copy.ended;
    add("status", message(status));
  }

  if (!compact) add("start", fullTime(`${startLocal}:00Z`, "UTC"));

  if (!r) add("frequency", message(copy.once));
  else {
    const {
      frequency,
      interval,
      weekdays = [],
      times = [],
      hours = [],
      minutes = [],
      months = [],
      setPositions = [],
    } = r;

    const duration = new Intl.NumberFormat(locale, {
      style: "unit",
      unit: units[frequency],
      unitDisplay: "long",
    }).format(interval);
    const every = message(copy.every, { duration });
    const workweek =
      weekdays.length === 5 &&
      days
        .slice(0, 5)
        .every((d) => weekdays.some((w) => w.day === d && !w.ordinal));
    const lastMonthly =
      frequency === "monthly" &&
      times.length === 1 &&
      !r.monthDays &&
      !r.yearDays &&
      !r.weekNumbers &&
      setPositions.length === 1 &&
      setPositions[0] === -1;
    const lastWorkday = lastMonthly && workweek;
    const lastSingle =
      lastMonthly && weekdays.length === 1 && !weekdays[0].ordinal;
    // Only collapse a continuous window with exactly this minute phase.
    const range =
      frequency === "minutely" &&
      interval <= 60 &&
      60 % interval === 0 &&
      hours.length > 0 &&
      hours.every((h, i) => h === hours[0] + i) &&
      minutes.length === 0 &&
      !setPositions.length;

    if (!range && !(lastWorkday && interval === 1)) add("frequency", every);
    if (months.length) {
      const month = new Intl.DateTimeFormat(locale, {
        month: "short",
        timeZone: "UTC",
      });
      add(
        "months",
        list.format(months.map((n) => month.format(Date.UTC(2024, n - 1, 1)))),
      );
    }
    if (lastWorkday) add("date", message(copy.lastWeekday));
    else if (weekdays.length) {
      add(
        "days",
        workweek
          ? `${day("MO")}–${day("FR")}`
          : list.format(
              weekdays.map((w) => {
                const label = day(w.day);
                if (lastSingle || w.ordinal === -1)
                  return message(copy.last, { day: label });
                if (!w.ordinal) return label;
                return message(w.ordinal < 0 ? copy.nthFromEnd : copy.nth, {
                  day: label,
                  n: number.format(Math.abs(w.ordinal)),
                });
              }),
            ),
      );
    }
    if (r.weekStart && (r.weekStart !== "MO" || r.weekNumbers || interval > 1))
      add("weekStart", day(r.weekStart));
    for (const field of ["monthDays", "yearDays", "weekNumbers"] as const) {
      const values = r[field];
      if (values?.length) add(field, list.format(values.map(ordinal)));
    }

    const digits = new Intl.NumberFormat(locale, {
      useGrouping: false,
      minimumIntegerDigits: 2,
    });
    const at = (h: number, m: number) => [h, m].map(digits.format).join(":");
    if (range) {
      const phase = Number(startLocal.slice(-2)) % interval;
      const window = `${at(hours[0], phase)}–${at(hours[hours.length - 1], 60 - interval + phase)}`;
      add("time", `${isolateText(window, "ltr")} · ${every}`);
    } else {
      if (times.length) {
        const clocks = times.map((value) => {
          const [hour, minute] = value.split(":").map(Number);
          return at(hour, minute);
        });
        add("time", isolateText(clocks.join(", "), "ltr"));
      }
      if (hours.length) add("hours", list.format(hours.map(number.format)));
      if (minutes.length)
        add("minutes", list.format(minutes.map(number.format)));
    }

    if (setPositions.length && !lastWorkday && !lastSingle)
      add("positions", list.format(setPositions.map(ordinal)));
    if (r.count) add("count", number.format(r.count));
    if (r.until)
      add(
        "until",
        fullTime(r.until, timeZone, new Date(r.until).getUTCSeconds() !== 0),
      );
  }

  const zone = canonical(timeZone);
  if (!compact || !zone || zone !== canonical(localZone)) add("zone", timeZone);
  if (nextRunAt)
    add(
      "next",
      compact && zone
        ? nextTime(nextRunAt, zone, now)
        : fullTime(nextRunAt, timeZone),
    );
  return rows;
}

export function versions(schedule: ScheduleDetail) {
  const links = [];

  if (schedule.previousScheduleId)
    links.push({
      id: schedule.previousScheduleId,
      label: message(copy.previousVersion),
      icon: "ArrowDownLeft",
    });

  if (schedule.nextScheduleId)
    links.push({
      id: schedule.nextScheduleId,
      label: message(copy.nextVersion),
      icon: "ArrowUpRight",
    });

  return links;
}

function browserZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function canonical(zone: string) {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions()
      .timeZone;
  } catch {
    return null;
  }
}

export function fullTime(iso: string, timeZone: string, seconds = false) {
  if (!canonical(timeZone)) return iso;
  return new Intl.DateTimeFormat(displayLocale(), {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: seconds ? "2-digit" : undefined,
    hourCycle: "h23",
    timeZone,
  }).format(new Date(iso));
}

// Calendar days in the schedule's zone can be shorter or longer than 24 hours.
function dayNumber(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day")) / 86_400_000;
}

function nextTime(iso: string, zone: string, now: Date) {
  const when = new Date(iso);
  const delta = dayNumber(when, zone) - dayNumber(now, zone);
  if (delta !== 0 && delta !== 1) return fullTime(iso, zone);
  const locale = displayLocale();
  const label = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
    delta,
    "day",
  );
  const clock = new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(when);
  return `${label} ${clock}`;
}
