import assert from "node:assert/strict";
import test from "node:test";

import { templateHtml } from "../../../../../../../tests/support/lit-template.js";
import { unseenCompleteMark } from "./unseen-complete.js";

test("marks an unseen finish where its owner places it, blinking at its Task's own phase", () => {
  const mark = (threadId) =>
    templateHtml(unseenCompleteMark(threadId, "task-row-meta"))
      .replace(/\s+/g, " ")
      .replaceAll(" >", ">");
  const delay = (threadId) =>
    Number(/--task-unseen-attention-delay: (-?\d+)ms/.exec(mark(threadId))[1]);

  assert.match(
    mark("thread-a"),
    /^<span class="task-row-meta task-unseen-complete" title="Completed - not viewed" aria-label="Completed - not viewed" style="--task-unseen-attention-delay: -?\d+ms"><\/span>$/,
  );
  assert.equal(delay("thread-a"), delay("thread-a"));
  const delays = new Set(
    ["alpha", "beta", "gamma", "delta"].map(delay),
  );
  assert.ok(delays.size > 1, "Tasks blink out of step");
  for (const value of delays) {
    assert.ok(value <= 0 && value > -2400 && value % 300 === 0);
  }
});
