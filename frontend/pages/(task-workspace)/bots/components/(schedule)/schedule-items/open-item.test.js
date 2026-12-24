import assert from "node:assert/strict";
import test from "node:test";
import { OpenItem } from "./open-item.js";

const flush = () => new Promise((resolve) => setImmediate(resolve));
const day = [new Date(2026, 11, 24), new Date(2026, 11, 25)];
const reservations = { key: "a:reservations", scheduleId: "a", botId: "pm", run: false, day, count: 1 };
const runs = { ...reservations, key: "a:runs", run: true, count: 12 };

test("only runs are read, from the start each time, as far as the reader went", async () => {
  const { limits, open } = fixture(runs);

  open.open();
  await flush();
  assert.deepEqual([open.runs.length, open.more], [10, true]);

  open.extend();
  open.extend();
  assert.equal(open.extending, true);
  await flush();
  assert.deepEqual([open.runs.length, open.more, open.extending], [12, false, false]);

  // Two more ran. Everything being read stays, and they come on top.
  open.follow({ ...runs, count: 14 });
  await flush();
  assert.equal(open.runs.length, 14);
  assert.deepEqual(limits, [10, 20, 22]);
});

test("a reservation reads its runs once it has become one", async () => {
  const { limits, open } = fixture(reservations);

  open.open();
  await flush();
  assert.equal(open.read.detail.scheduleId, "a");
  assert.deepEqual([open.runs, limits], [[], []]);

  open.follow({ ...runs, count: 1 });
  await flush();
  assert.deepEqual([open.runs.length, open.more, limits], [1, false, [10]]);
});

test("a failure to read further keeps the runs, and a retry asks for as many", async () => {
  const { limits, open, fail } = fixture(runs);

  open.open();
  await flush();
  fail(true);
  open.extend();
  await flush();
  assert.deepEqual([open.runs.length, open.extending, open.read.failed], [10, true, "a"]);

  fail(false);
  open.open();
  await flush();
  assert.deepEqual([open.runs.length, open.extending, open.read.failed], [12, false, null]);
  assert.deepEqual(limits, [10, 20, 20]);
});

test("a read that was replaced leaves nothing behind", async () => {
  const pages = [];
  const open = new OpenItem(
    runs,
    () => {},
    async (_, scheduleId) => ({ scheduleId }),
    () => {
      const page = Promise.withResolvers();
      pages.push(page);
      return page.promise;
    },
  );

  open.open();
  open.follow(runs);
  pages[1].resolve({ runs: ["new"], more: false });
  await flush();
  pages[0].resolve({ runs: ["old"], more: true });
  await flush();
  assert.deepEqual([open.runs, open.more], [["new"], false]);
});

// As many runs as the item has, unless told to fail.
function fixture(item) {
  const limits = [];
  let failing = false;
  const open = new OpenItem(
    item,
    () => {},
    async (_, scheduleId) => ({ scheduleId }),
    async ({ limit }) => {
      limits.push(limit);
      if (failing) throw new Error("offline");
      const all = Array.from({ length: open.item.count }, (_, i) => i);
      return { runs: all.slice(0, limit), more: all.length > limit };
    },
  );
  return {
    limits,
    open,
    fail: (value) => {
      failing = value;
    },
  };
}
