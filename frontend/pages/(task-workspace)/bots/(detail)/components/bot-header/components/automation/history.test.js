import assert from "node:assert/strict";
import test from "node:test";
import { RunHistory } from "./history.js";

process.env.TZ = "Asia/Seoul";

test("history admits only one load and retries the same days in place", async () => {
  const { requests, history } = fixture();

  history.more();
  history.retry();
  history.close();
  assert.equal(requests.length, 0);

  history.open("a");
  history.open("b");
  history.more();
  history.retry();
  assert.equal(requests.length, 1);

  requests[0].reject(new Error("first"));
  await Promise.resolve();
  assert.equal(history.status, "failed");

  history.more();
  history.open("b");
  history.retry();
  assert.deepEqual(requests[1].days, requests[0].days);
  requests[1].answer({ 0: ["1"], 13: ["2"] }, "2026-06-03T14:59:00Z");
  await Promise.resolve();
  assert.equal(history.status, "ready");
  const shown = history.days;

  history.retry();
  history.open("b");
  history.more();
  history.more();
  assert.equal(requests.length, 3);

  requests[2].reject(new Error("older"));
  await Promise.resolve();
  history.retry();
  assert.equal(requests[3].bot, "a");
  assert.deepEqual(requests[3].days, requests[2].days);
  requests[3].answer({ 13: ["3"] }, null);
  await Promise.resolve();
  assert.equal(history.status, "end");
  assert.deepEqual(
    history.days.map(({ items }) => items.map(({ scheduleId }) => scheduleId)),
    [["2"], ["1"], ["3"]],
  );
  // What was there stays, with what is open in it.
  assert.ok(shown.every(({ items }, i) => items === history.days[i].items));

  history.more();
  history.open("b");
  history.retry();
  assert.equal(requests.length, 4);

  history.close();
  assert.deepEqual(history.days, []);
});

test("history asks for whole days up to today, then up to the day of the next run", async () => {
  const { requests, history } = fixture();

  history.open("a");
  const today = new Date();
  const [first] = requests;
  assert.equal(first.days.length, 15);
  assert.ok(first.days.every((day) => day.getHours() === 0));
  assert.ok(first.days.at(-2) <= today && today < first.days.at(-1));

  // 23:59 on the 3rd in Seoul.
  first.answer({}, "2026-06-03T14:59:00Z");
  await Promise.resolve();
  history.more();
  assert.deepEqual(requests[1].days.slice(-2), [new Date(2026, 5, 3), new Date(2026, 5, 4)]);
});

test("a day begins with the schedule that ran last", async () => {
  const { requests, history } = fixture();

  history.open("a");
  requests[0].answer({ 13: ["early", "late", "middle"] }, null, {
    early: ["01:00", "02:00"],
    late: ["00:00", "09:00"],
    middle: ["03:00", "03:00"],
  });
  await Promise.resolve();
  assert.deepEqual(
    history.days[0].items.map(({ scheduleId }) => scheduleId),
    ["late", "middle", "early"],
  );
});

test("closing every active state invalidates the opening, even for the same bot and days", async () => {
  const { requests, history } = fixture();

  for (const bot of ["a", "b"]) {
    history.open(bot);
    history.close();
    assert.equal(requests.at(-1).signal.aborted, true);
  }

  history.open("a");
  requests[0].answer({ 13: ["late"] }, null);
  requests[1].reject(new Error("stale"));
  await Promise.resolve();
  assert.equal(history.status, "loading");
  assert.deepEqual(history.days, []);

  requests[2].answer({}, "2026-06-03T00:00:00Z");
  await Promise.resolve();
  history.close();
  assert.equal(history.status, "closed");

  history.open("b");
  requests[3].reject(new Error("failure"));
  await Promise.resolve();
  history.close();

  history.open("b");
  requests[4].answer({}, null);
  await Promise.resolve();
  assert.equal(history.status, "end");
});

// `answer` takes the schedules of each day by its place among the days asked
// for, and the times in UTC a schedule ran between.
function fixture() {
  const requests = [];
  const history = new RunHistory(
    () => {},
    (bot, days, signal) => {
      const { promise, resolve, reject } = Promise.withResolvers();
      const answer = (found, earlierAt, times = {}) => {
        const ids = Object.values(found).flat();
        const at = (time) => `2026-12-24T${time}:00Z`;
        resolve({
          schedules: ids.map((scheduleId) => ({ scheduleId, botId: bot, name: scheduleId })),
          days: days.slice(1).map((_, i) => ({
            runs: (found[i] ?? []).map((scheduleId) => {
              const [first, last] = times[scheduleId] ?? ["00:00", "00:00"];
              return { scheduleId, firstAt: at(first), lastAt: at(last), count: 1, rejected: 0, unconfirmed: 0 };
            }),
          })),
          earlierAt,
        });
      };
      requests.push({ bot, days, signal, answer, reject });
      return promise;
    },
  );
  return { requests, history };
}
