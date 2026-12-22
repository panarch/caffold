import assert from "node:assert/strict";
import test from "node:test";
import { applyDisplayLocale } from "#app/localization.js";

import { runGroupPresentation } from "./model.js";

test("says how many commands ran and how many did not succeed", () => {
  assert.deepEqual(
    runGroupPresentation("command", [
      command("completed"),
      command("failed"),
      command("completed", 2),
      command("declined"),
    ]),
    { label: "4 commands", inProgress: false, failed: 2, declined: 1, statusLabel: "2 failed · 1 declined" },
  );
});

test("leaves out results nothing had", () => {
  assert.deepEqual(
    runGroupPresentation("command", [command("completed"), command("completed", 0)]),
    { label: "2 commands", inProgress: false, failed: 0, declined: 0, statusLabel: "" },
  );
});

test("counts only the commands, not the thinking folded in with them", () => {
  assert.deepEqual(
    runGroupPresentation("command", [
      thinking(),
      command("completed"),
      thinking(),
      command("failed"),
      thinking(),
    ]),
    { label: "2 commands", inProgress: false, failed: 1, declined: 0, statusLabel: "1 failed" },
  );
});

test("says how many tools were called and how many did not succeed", () => {
  assert.deepEqual(
    runGroupPresentation("tool-call", [
      toolCall("completed"),
      thinking(),
      toolCall("failed"),
      toolCall("declined"),
      toolCall("completed"),
    ]),
    { label: "4 tool calls", inProgress: false, failed: 1, declined: 1, statusLabel: "1 failed · 1 declined" },
  );
});

test("counts a running command without treating its exit code as a result", () => {
  const summary = runGroupPresentation("command", [
    command("completed", 0),
    command("inProgress", 1),
  ]);

  assert.deepEqual(summary, {
    label: "2 commands",
    inProgress: true,
    failed: 0,
    declined: 0,
    statusLabel: "Running",
  });
});

test("keeps progress alongside results until the last parallel call ends", () => {
  const events = [
    toolCall("inProgress"),
    thinking(),
    toolCall("failed"),
    toolCall("declined"),
    toolCall("inProgress"),
  ];
  const summary = () => runGroupPresentation("tool-call", events);

  assert.deepEqual(summary(), {
    label: "4 tool calls",
    inProgress: true,
    failed: 1,
    declined: 1,
    statusLabel: "Running · 1 failed · 1 declined",
  });

  events[4] = toolCall("completed");
  assert.equal(summary().inProgress, true);

  events[0] = toolCall("completed");
  assert.equal(summary().inProgress, false);
  assert.equal(summary().statusLabel, "1 failed · 1 declined");
});

test("the Korean summary uses short counts, including double digits", (t) => {
  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  const calls = [
    ...Array.from({ length: 12 }, () => toolCall("failed")),
    toolCall("declined"),
    toolCall("inProgress"),
  ];

  assert.deepEqual(runGroupPresentation("tool-call", calls), {
    label: "도구 14개 호출",
    inProgress: true,
    failed: 12,
    declined: 1,
    statusLabel: "진행 중 · 실패 12 · 거절 1",
  });
});

function command(status, exitCode) {
  return { type: "command_execution", payload: { status, exitCode } };
}

function toolCall(status) {
  return { type: "tool_call", payload: { status, name: "read_note" } };
}

function thinking() {
  return { type: "reasoning", payload: { summary: [], content: [""] } };
}
