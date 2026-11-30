import assert from "node:assert/strict";
import test from "node:test";

import { TaskListReorder } from "./reorder.js";

test("reapplies the Task move during saving and takes the server order during refresh", async (t) => {
  const a = { threadId: "a", title: "A" };
  const b = { threadId: "b", title: "B" };
  const c = { threadId: "c", title: "C" };
  const group = { id: "app", tasks: [a, b] };
  const other = { id: "other", name: "Other", tasks: [] };
  const { reorder, list, save, reading, fresh, fetch, finished } = fixture(t, [group, other]);

  const moved = reorder.moveTask("b", "a");
  assert.deepEqual(group.tasks, [b, a]);
  assert.equal(reorder.pending, true);
  assert.equal(await reorder.moveSection("other", "app"), false);

  list.sections = [{ id: "app", tasks: [a, c, b] }];
  reorder.reapply();
  assert.deepEqual(list.sections[0].tasks, [b, a, c]);

  save.resolve(Response.json({ changed: true }));
  await reading.promise;
  assert.equal(reorder.pending, true);
  assert.equal(await reorder.moveTask("a", "b"), false);
  assert.equal(fetch.mock.callCount(), 1);
  list.sections = [{ id: "app", tasks: [c, a, b] }];
  reorder.reapply();
  assert.deepEqual(list.sections[0].tasks, [c, a, b]);

  fresh.resolve(list);
  assert.equal(await moved, true);
  assert.equal(reorder.pending, false);
  assert.deepEqual(finished, [{ groupId: "app", saved: true }]);
});

test("a refused Section move restores surviving Sections and keeps the new ones", async (t) => {
  const a = { id: "a", name: "A", tasks: [] };
  const b = { id: "b", name: "B", tasks: [] };
  const c = { id: "c", name: "C", tasks: [] };
  const { reorder, list, save, reading, fresh, errors } = fixture(t, [a, b, c]);

  const moved = reorder.moveSection("c", "b");
  assert.deepEqual(list.sections, [a, c, b]);
  const added = { id: "added", name: "Added", tasks: [] };
  const renamed = { ...b, name: "Renamed" };
  list.sections = [added, renamed, c];
  reorder.reapply();
  assert.deepEqual(list.sections, [added, c, renamed]);
  save.resolve(Response.json({}, { status: 409 }));
  await reading.promise;
  assert.deepEqual(list.sections, [renamed, c, added]);
  assert.deepEqual(errors, [null, "C"]);
  assert.equal(reorder.pending, true);

  fresh.resolve(list);
  assert.equal(await moved, false);
  assert.equal(reorder.pending, false);
});

test("a refused Task move leaves its former group absent", async (t) => {
  const group = { id: "app", tasks: [{ id: "a" }, { id: "b", title: "B" }] };
  const { reorder, list, save, reading, fresh } = fixture(t, [group]);
  const moved = reorder.moveTask("b", "a");
  const other = { id: "other", tasks: [{ id: "c" }] };
  list.sections = [other];
  reorder.reapply();

  save.resolve(Response.json({}, { status: 409 }));
  await reading.promise;
  assert.deepEqual(list.sections, [other]);
  assert.deepEqual(other.tasks, [{ id: "c" }]);
  fresh.resolve(null);
  assert.equal(await moved, false);
  assert.equal(reorder.pending, false);
});

test("a failed fresh read releases a successfully saved move", async (t) => {
  const a = { id: "a", title: "A" };
  const b = { id: "b", title: "B" };
  const { reorder, list, save, reading, fresh, errors } = fixture(t, []);
  list.pinned.tasks = [a, b];
  const moved = reorder.moveTask("a", null);
  save.resolve(Response.json({ changed: true }));
  await reading.promise;
  fresh.resolve(null);

  assert.equal(await moved, true);
  assert.equal(reorder.pending, false);
  assert.deepEqual(list.pinned.tasks, [b, a]);
  assert.deepEqual(errors, [null]);
});

test("rejects a Task destination outside its group", async (t) => {
  const group = { id: "app", tasks: [{ threadId: "a" }] };
  const { reorder, list, fetch } = fixture(t, [group]);
  list.pinned.tasks = [{ threadId: "p" }];
  assert.equal(await reorder.moveTask("a", "p"), false);
  assert.deepEqual(group.tasks, [{ threadId: "a" }]);
  assert.equal(reorder.pending, false);
  assert.equal(fetch.mock.callCount(), 0);
});

test("leaves an already adjacent Section in place without saving", async (t) => {
  const sections = [{ id: "a" }, { id: "b" }];
  const { reorder, list, fetch } = fixture(t, sections);
  assert.equal(await reorder.moveSection("a", "b"), false);
  assert.equal(list.sections, sections);
  assert.equal(reorder.pending, false);
  assert.equal(fetch.mock.callCount(), 0);
});

// The write and the subsequent canonical read can be answered independently.
function fixture(t, sections) {
  const previous = globalThis.window;
  globalThis.window = { location: { origin: "http://127.0.0.1" } };
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  const list = { pinned: { id: "pinned", tasks: [] }, sections };
  const save = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", () => save.promise);
  const reading = Promise.withResolvers();
  const fresh = Promise.withResolvers();
  const errors = [];
  const finished = [];
  const reorder = new TaskListReorder({
    sections: () => list.sections,
    setSections: (order) => { list.sections = order; },
    taskGroups: () => [list.pinned, ...list.sections],
    refresh: () => {
      reading.resolve();
      return fresh.promise;
    },
    showOrder: (_mode, title) => errors.push(title),
    finished: (_move, groupId, saved) => finished.push({ groupId, saved }),
  });
  return { reorder, list, save, reading, fresh, fetch, errors, finished };
}
