import assert from "node:assert/strict";
import test from "node:test";

import { taskDetailId, taskIdOf } from "./task-identity.js";

test("list and detail helpers read the existing Task ID fields", () => {
  assert.equal(taskIdOf({ threadId: "listed", id: "other" }), "listed");
  assert.equal(taskIdOf({ id: "fallback" }), "fallback");
  assert.equal(taskIdOf({ threadId: "", id: "other" }), "");
  assert.equal(taskIdOf(null), "");
  assert.equal(taskDetailId({ task: { threadId: "nested" } }), "nested");
  assert.equal(taskDetailId(undefined), "");
});
