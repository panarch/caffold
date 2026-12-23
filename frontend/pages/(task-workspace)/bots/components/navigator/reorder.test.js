import assert from "node:assert/strict";
import test from "node:test";

import { BotListReorder } from "./reorder.js";

test("a bot cannot be reordered before a member of another workspace", async (t) => {
  const { reorder, list, fetch } = fixture(t);
  const before = list.groups;
  const changed = await reorder.move({ mode: "bots", id: "a", beforeId: "c" });

  assert.equal(changed, false);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(list.groups, before);
});

test("a live snapshot keeps a pending move, then the fresh read wins", async (t) => {
  const { reorder, list, save, reading, fresh } = fixture(t);
  const original = list.groups;
  const moved = reorder.move({ mode: "bots", id: "b", beforeId: "a" });
  const order = () => list.groups[0].bots.map((bot) => bot.botId);
  assert.deepEqual(order(), ["b", "a"]);

  list.groups = original;
  reorder.reapply();
  assert.deepEqual(order(), ["b", "a"]);
  assert.equal(await reorder.move({ mode: "workspaces", id: "two", beforeId: "one" }), false);

  save.resolve(Response.json(null));
  await reading.promise;
  assert.equal(reorder.pending, true);
  list.groups = original;
  reorder.reapply();
  assert.deepEqual(order(), ["a", "b"]);
  fresh.resolve();
  assert.equal(await moved, true);
  assert.equal(reorder.pending, false);
});

test("a refused workspace move restores surviving groups with current members", async (t) => {
  const { reorder, list, save, reading, fresh, errors } = fixture(t);
  const [one, two] = list.groups;
  const moved = reorder.move({ mode: "workspaces", id: "two", beforeId: "one" });
  assert.deepEqual(list.groups, [two, one]);

  const empty = { ...one, bots: [] };
  const added = { workspaceId: "three", name: "Three", bots: [] };
  list.groups = [added, two, empty];
  reorder.reapply();

  save.resolve(Response.json({}, { status: 409 }));
  await reading.promise;
  assert.deepEqual(list.groups, [empty, two, added]);
  assert.deepEqual(errors, [null, "Two"]);
  fresh.resolve();
  assert.equal(await moved, false);
});

function fixture(t) {
  const previous = globalThis.window;
  globalThis.window = { location: { origin: "http://127.0.0.1" } };
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });

  const list = { groups: [
    { workspaceId: "one", name: "One", bots: [{ botId: "a" }, { botId: "b" }] },
    { workspaceId: "two", name: "Two", bots: [{ botId: "c" }] },
  ] };
  const save = Promise.withResolvers();
  const reading = Promise.withResolvers();
  const fresh = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", () => save.promise);
  const errors = [];
  const reorder = new BotListReorder({
    groups: () => list.groups,
    setGroups: (groups) => { list.groups = groups; },
    refresh: () => {
      reading.resolve();
      return fresh.promise;
    },
    showOrder: (_mode, title) => errors.push(title),
    finished() {},
  });
  return { reorder, list, fetch, save, reading, fresh, errors };
}
