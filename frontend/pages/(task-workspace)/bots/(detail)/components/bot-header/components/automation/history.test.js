import assert from "node:assert/strict";
import test from "node:test";
import { RunHistory } from "./history.js";

function fixture() {
  const requests = [];
  const history = new RunHistory(
    () => {},
    (bot, cursor, signal) => {
      const request = Promise.withResolvers();
      requests.push({ bot, cursor, signal, ...request });
      return request.promise;
    },
    async (_, scheduleId) => ({ scheduleId, prompt: "saved" }),
  );
  return { requests, history };
}

test("history admits only one load and retries the same page in place", async () => {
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
  assert.equal(requests[1].cursor, null);
  requests[1].resolve({ runs: [{ runId: "1" }], nextCursor: "page2" });
  await Promise.resolve();
  assert.equal(history.status, "ready");

  const run = { runId: "1", schedule: { scheduleId: "a" } };
  history.toggle("a", run);
  await Promise.resolve();
  const read = history.expanded.get("1");
  assert.equal(read.detail.prompt, "saved");

  history.retry();
  history.open("b");
  history.more();
  history.more();
  assert.equal(requests.length, 3);

  requests[2].reject(new Error("older"));
  await Promise.resolve();
  history.retry();
  assert.equal(requests[3].cursor, "page2");
  assert.equal(requests[3].bot, "a");
  requests[3].resolve({ runs: [{ runId: "2" }], nextCursor: null });
  await Promise.resolve();
  assert.equal(history.status, "end");
  assert.deepEqual(
    history.rows.map((r) => r.runId),
    ["1", "2"],
  );
  assert.deepEqual([...history.expanded.keys()], ["1"]);

  history.more();
  history.open("b");
  history.retry();
  assert.equal(requests.length, 4);

  history.close();
  assert.deepEqual(history.rows, []);
  assert.equal(history.expanded.size, 0);
  assert.equal(read.opened, false);
});

test("closing every active state invalidates the opening, even for the same bot and cursor", async () => {
  const { requests, history } = fixture();

  for (const bot of ["a", "b"]) {
    history.open(bot);
    history.close();
    assert.equal(requests.at(-1).signal.aborted, true);
  }

  history.open("a");
  requests[0].resolve({ runs: [{ runId: "late" }], nextCursor: null });
  requests[1].reject(new Error("stale"));
  await Promise.resolve();
  assert.equal(history.status, "loading");
  assert.deepEqual(history.rows, []);

  requests[2].resolve({ runs: [], nextCursor: "more" });
  await Promise.resolve();
  history.close();
  assert.equal(history.status, "closed");

  history.open("b");
  requests[3].reject(new Error("failure"));
  await Promise.resolve();
  history.close();

  history.open("b");
  requests[4].resolve({ runs: [], nextCursor: null });
  await Promise.resolve();
  assert.equal(history.status, "end");
  assert.equal(requests[4].cursor, null);
});
