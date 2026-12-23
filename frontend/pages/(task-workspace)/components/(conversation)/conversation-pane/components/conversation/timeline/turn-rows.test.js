import assert from "node:assert/strict";
import test from "node:test";

import { turnGroupEntries } from "./turn-rows.js";

const options = {
  taskId: "thread",
  active: false,
  pendingApprovalIds: new Set(),
  filePathPresentationBase: "",
};

test("a late approval result keeps the work summary at the answer's position", () => {
  const answer = item("answer", "assistant_message", { text: "Done.", phase: "final" });
  const resolved = item("resolved", "approval_resolved", { approvalId: "question" });
  const end = item("end", "turn_completed", { status: "completed" });

  const rows = turnGroupEntries(
    { kind: "turn", turnId: "turn", events: [answer, resolved, end] },
    options,
  );
  assert.deepEqual(
    rows.map(([, entry]) => entry.kind),
    ["turn-work", "assistant-message"],
  );
  const [sources, summary] = rows[0];
  assert.deepEqual(sources, [resolved, answer]);
  assert.deepEqual(summary.events, [resolved]);
  assert.equal(rows[1][1].event, answer);
});

test("an implicit turn keeps its disclosure key when earlier history changes its index", () => {
  const events = [
    item("check", "command_execution", { status: "completed" }),
    item("end", "turn_completed", { status: "completed" }),
  ];
  const work = (turnId) => turnGroupEntries({ kind: "turn", turnId, events }, options)[0][1];
  assert.equal(work("implicit-0").identity, "thread:turn-work:check");
  assert.equal(work("implicit-5").identity, work("implicit-0").identity);
});

function item(id, type, payload) {
  return { id, type, taskId: "thread", payload };
}
