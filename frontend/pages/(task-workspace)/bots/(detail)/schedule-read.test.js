import assert from "node:assert/strict";
import test from "node:test";
import { ScheduleRead } from "./schedule-read.js";

test("a newer read owns the prompt even after closing and reopening the same ID", async () => {
  const { calls, read } = fixture();

  const first = read.open("one", "a");
  read.close();

  const second = read.open("two", "a");
  const third = read.open("two", "b");
  assert.ok(calls[0].signal.aborted && calls[1].signal.aborted);

  calls[2].resolve({ scheduleId: "b", prompt: "latest" });
  calls[1].reject(new Error("stale"));
  calls[0].resolve({ scheduleId: "a", prompt: "old" });
  await Promise.all([first, second, third]);

  assert.equal(read.detail.prompt, "latest");
  assert.equal(read.failed, null);

  read.close();
  assert.equal(read.detail, null);
});

test("failure retains the displayed version and a late transition cannot overwrite a retry", async () => {
  const { calls, read } = fixture();

  const first = read.open("bot", "a");
  calls[0].resolve({ scheduleId: "a" });
  await first;

  const second = read.open("bot", "b");
  calls[1].reject(new Error("failed"));
  await second;

  assert.equal(read.detail.scheduleId, "a");
  assert.equal(read.failed, "b");

  let commit;
  const retry = read.open("bot", read.failed, async (swap) => {
    commit = swap;
  });
  calls[2].resolve({ scheduleId: "b" });
  await retry;

  read.close();
  commit();
  assert.equal(read.opened, false);
  assert.equal(read.detail, null);
});

test("a run shows the spinner only after 180ms and releases its timer on close", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, read } = fixture();

  const first = read.open("bot", "a");
  t.mock.timers.tick(179);
  assert.equal(read.spinningId, null);

  t.mock.timers.tick(1);
  assert.equal(read.spinningId, "a");

  read.close();
  calls[0].resolve({ scheduleId: "a" });
  await first;
  assert.equal(read.spinningId, null);

  const quick = read.open("bot", "a");
  calls[1].resolve({ scheduleId: "a" });
  await quick;
  t.mock.timers.tick(500);
  assert.equal(read.spinningId, null);
});

test("live updates while opening keep the latest timing without fetching the prompt again", async () => {
  const { calls, read } = fixture();

  const first = read.open("bot", "a");

  read.refresh("bot", []);
  read.refresh("bot", [{ scheduleId: "a", nextRunAt: "new", issueId: "issue" }]);
  calls[0].resolve({
    scheduleId: "a",
    prompt: "original",
    active: true,
    nextRunAt: "old",
  });
  await first;

  assert.equal(read.detail.nextRunAt, "new");
  assert.equal(read.detail.prompt, "original");
  assert.equal(read.detail.issueId, "issue");
  assert.equal(calls.length, 1);
});

test("a replacement during a pending read gets its link from the server", async () => {
  const { calls, read } = fixture();

  const first = read.open("bot", "a");

  read.refresh("bot", [{ scheduleId: "b" }]);
  calls[0].resolve({ scheduleId: "a", active: true, nextScheduleId: null });
  await first;

  assert.equal(calls[1].id, "a");
  assert.equal(read.pending, true);

  calls[1].resolve({ scheduleId: "a", active: false, nextScheduleId: "b" });
  await calls[1].promise;
  assert.equal(read.detail.nextScheduleId, "b");

  read.refresh("bot", []);
  assert.equal(calls.length, 2);
});

function fixture() {
  const calls = [];
  const read = new ScheduleRead(
    () => {},
    (bot, id, signal) => {
      const request = Promise.withResolvers();
      calls.push({ bot, id, signal, ...request });
      return request.promise;
    },
  );

  return { calls, read };
}
