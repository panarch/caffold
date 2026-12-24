import assert from "node:assert/strict";
import test from "node:test";
import { MonthRead } from "./month-read.js";

const december = { days: [new Date(2026, 10, 29), new Date(2026, 10, 30), new Date(2026, 11, 1)] };
const january = { days: [new Date(2026, 11, 27), new Date(2026, 11, 28), new Date(2026, 11, 29)] };
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("another month starts empty and takes only its own answer", async () => {
  const { calls, read } = fixture();

  read.open(december);
  calls[0].resolve("december");
  await flush();
  assert.equal(read.answer, "december");

  read.open(january);
  assert.equal(read.answer, null);
  read.open(december);
  assert.ok(calls[1].signal.aborted);
  calls[2].resolve("december again");
  calls[1].resolve("january");
  await flush();
  assert.equal(read.answer, "december again");
  assert.equal(read.pending, false);
});

test("a change during a read is read after it, once", async () => {
  const { calls, read } = fixture();

  read.open(december);
  read.open({ days: december.days.map((day) => new Date(day)) });
  read.open(december);
  assert.equal(calls.length, 1);

  calls[0].resolve("before the change");
  await flush();
  assert.equal(calls.length, 2);
  calls[1].resolve("after the change");
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(read.answer, "after the change");
});

test("a failed read keeps the month on screen until another answers", async () => {
  const { calls, read } = fixture();

  read.open(december);
  calls[0].resolve("december");
  await flush();
  read.open(december);
  calls[1].reject(new Error("offline"));
  await flush();
  assert.deepEqual([read.answer, read.failed], ["december", true]);

  read.open(december);
  calls[2].resolve("later");
  await flush();
  assert.deepEqual([read.answer, read.failed], ["later", false]);
});

test("a stopped read changes nothing and can start again", async () => {
  const { calls, read } = fixture();

  read.open(december);
  read.stop();
  calls[0].resolve("late");
  await flush();
  assert.deepEqual([read.answer, read.pending], [null, false]);

  read.open(december);
  calls[1].resolve("december");
  await flush();
  assert.equal(read.answer, "december");
});

function fixture() {
  const calls = [];
  const read = new MonthRead(
    () => {},
    (_, signal) => {
      const call = { ...Promise.withResolvers(), signal };
      calls.push(call);
      return call.promise;
    },
  );
  return { calls, read };
}
