import type { DayReservations, DayRuns, ScheduleDays } from "#app/api.js";

// What one schedule has in one day: its runs, or what is still ahead. However
// often it comes up, it is one item.
export interface ScheduleItem {
  key: string;
  scheduleId: string;
  botId: string;
  name: string;
  // Where its day starts, and where it ends.
  day: [Date, Date];
  run: boolean;
  first: Date;
  last: Date;
  count: number;
  rejected: number;
  unconfirmed: number;
}

// The items of each day that has any, by when the day starts. The earliest
// comes first. `days` are the ones the server was asked for.
export function itemsByDay(
  days: Date[],
  answer: ScheduleDays,
  shown: (botId: string) => boolean = () => true,
) {
  const schedules = new Map(
    answer.schedules
      .filter(({ botId }) => shown(botId))
      .map((schedule) => [schedule.scheduleId, schedule]),
  );
  const items = new Map<number, ScheduleItem[]>();

  answer.days.forEach(({ runs, reservations = [] }, i) => {
    const day: ScheduleItem["day"] = [days[i], days[i + 1]];
    const item = (
      row: DayReservations & Partial<DayRuns>,
      kind: "runs" | "reservations",
    ) => {
      const schedule = schedules.get(row.scheduleId);
      if (!schedule) return [];

      return {
        ...schedule,
        key: `${row.scheduleId}:${kind}`,
        day,
        run: kind === "runs",
        first: new Date(row.firstAt),
        last: new Date(row.lastAt),
        count: row.count,
        rejected: row.rejected ?? 0,
        unconfirmed: row.unconfirmed ?? 0,
      };
    };
    const all = [
      ...runs.flatMap((row) => item(row, "runs")),
      ...reservations.flatMap((row) => item(row, "reservations")),
    ];
    if (!all.length) return;

    all.sort(
      (a, b) =>
        a.first.getTime() - b.first.getTime() || a.name.localeCompare(b.name),
    );
    items.set(day[0].getTime(), all);
  });
  return items;
}
