import assert from "node:assert/strict";
import test from "node:test";
import { itemsByDay } from "./schedule-days.js";

process.env.TZ = "Asia/Seoul";

const days = [new Date(2026, 11, 23), new Date(2026, 11, 24), new Date(2026, 11, 25)];
const answer = {
  schedules: [
    { scheduleId: "check", botId: "pm", name: "Service check" },
    { scheduleId: "review", botId: "docs", name: "Review" },
  ],
  days: [
    { runs: [], reservations: [] },
    {
      runs: [row("check", "00:00", "04:30", 10, { rejected: 1, unconfirmed: 0 })],
      reservations: [row("check", "05:00", "08:00", 7), row("review", "05:00", "05:00", 1)],
    },
  ],
};

test("a day names a schedule once for its runs and once for what is ahead", () => {
  const items = itemsByDay(days, answer);

  assert.deepEqual([...items.keys()], [days[1].getTime()]);
  const [runs, ...ahead] = items.get(days[1].getTime());
  assert.deepEqual([runs.name, runs.run, runs.count, runs.rejected], ["Service check", true, 10, 1]);
  assert.deepEqual(runs.day, [days[1], days[2]]);
  assert.equal(runs.last.getTime(), Date.parse("2026-12-24T04:30:00Z"));
  assert.deepEqual(
    ahead.map(({ name, run, count }) => [name, run, count]),
    [
      ["Review", false, 1],
      ["Service check", false, 7],
    ],
  );
  assert.equal(new Set([runs, ...ahead].map(({ key }) => key)).size, 3);
});

test("a Bot left out takes its schedules with it, and the days it alone had", () => {
  const shown = (bots) => [...itemsByDay(days, answer, (botId) => bots.includes(botId)).values()];

  assert.deepEqual(shown(["docs"]).flat().map(({ name }) => name), ["Review"]);
  assert.deepEqual(shown([]), []);
});

function row(scheduleId, first, last, count, ended = {}) {
  const at = (time) => `2026-12-24T${time}:00Z`;
  return { scheduleId, firstAt: at(first), lastAt: at(last), count, ...ended };
}
