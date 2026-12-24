// A month as whole weeks in the device's time zone. Every day is the moment
// it starts at, so a day that a clock change makes longer or shorter keeps
// its own edges.

export function monthOf(day: Date) {
  return new Date(day.getFullYear(), day.getMonth(), 1);
}

export function monthAfter(month: Date, months: number) {
  return new Date(month.getFullYear(), month.getMonth() + months, 1);
}

export function dayAfter(day: Date, days: number) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days);
}

export function dayKey(day: Date) {
  return `${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`;
}

// The weeks a month reaches into, four to six of them.
export function monthDays(month: Date, firstWeekday: number) {
  const lead = (month.getDay() - firstWeekday + 7) % 7;
  const length = dayAfter(monthAfter(month, 1), -1).getDate();
  const weeks = Math.ceil((lead + length) / 7);
  return Array.from({ length: weeks * 7 }, (_, i) => dayAfter(month, i - lead));
}

type WeekLocale = Intl.Locale & {
  getWeekInfo?(): { firstDay: number };
  weekInfo?: { firstDay: number };
};

// Sunday is 0, as `Date` counts. A browser that does not know its locale's
// week starts it on Sunday.
export function firstWeekday(language: string) {
  const locale: WeekLocale = new Intl.Locale(language);
  const week = locale.getWeekInfo?.() ?? locale.weekInfo;
  return (week?.firstDay ?? 7) % 7;
}
