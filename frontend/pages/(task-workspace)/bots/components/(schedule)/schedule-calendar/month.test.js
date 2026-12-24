import assert from "node:assert/strict";
import test from "node:test";
import { dayAfter, dayKey, firstWeekday, monthDays, monthOf } from "./month.js";

test("a month shows the whole weeks it reaches into", () => {
  process.env.TZ = "Asia/Seoul";
  const edges = (year, month, firstDay) => {
    const days = monthDays(new Date(year, month, 1), firstDay);
    return [dayKey(days[0]), dayKey(days.at(-1)), days.length / 7];
  };

  assert.deepEqual(edges(2026, 11, 0), ["2026-11-29", "2027-1-2", 5]);
  assert.deepEqual(edges(2026, 11, 1), ["2026-11-30", "2027-1-3", 5]);
  // Four weeks exactly, and six.
  assert.deepEqual(edges(2026, 1, 0), ["2026-2-1", "2026-2-28", 4]);
  assert.deepEqual(edges(2026, 7, 0), ["2026-7-26", "2026-9-5", 6]);
});

test("a day starts at its own midnight across a clock change", () => {
  process.env.TZ = "America/New_York";
  const days = monthDays(monthOf(new Date(2026, 2, 20)), 0);

  assert.ok(days.every((day) => day.getHours() === 0));
  const change = days.find((day) => dayKey(day) === "2026-3-8");
  assert.equal(dayAfter(change, 1) - change, 23 * 60 * 60 * 1000);
});

test("a week starts on the day its language expects", () => {
  assert.equal(firstWeekday("ko"), 0);
  assert.equal(firstWeekday("de"), 1);
  assert.equal(firstWeekday("ar"), 6);
});
