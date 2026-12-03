import assert from "node:assert/strict";
import test from "node:test";
import { commandPresentation } from "./model.js";

const event = (status, payload = {}) => ({
  id: "event_command",
  threadId: "thread_command",
  type: "command_execution",
  createdMs: 1_767_450_000_000,
  payload: {
    itemId: "command_item",
    command: "cargo test",
    cwd: "src",
    status,
    ...payload,
  },
});

test("flattens a multi-line script into one row line", () => {
  // Why the one-line form is the model's to make is commandPresentation's to
  // say; this pins that it is made.
  const script = "sed -n '1,3p' a.md\nprintf 'x'\n\tgit  status";
  const presentation = commandPresentation(
    event("completed", { command: script, exitCode: 0 }),
  );

  assert.equal(presentation.commandLine, "sed -n '1,3p' a.md printf 'x' git status");
  assert.equal(presentation.commandDirection, "ltr");

  const blank = commandPresentation(event("completed", { command: "  \n  " }));
  assert.equal(
    blank.commandLine,
    "(command unavailable)",
    "a command that is only whitespace falls back on a placeholder",
  );
  assert.equal(blank.commandDirection, "auto");
});

test("presents a running command as the row it ends as, in progress", () => {
  assert.deepEqual(
    commandPresentation(event("inProgress", { output: "Compiling caffold" })),
    {
      commandKey: "item:thread_command::command_item",
      commandLine: "cargo test",
      commandDirection: "ltr",
      metadata: "",
      status: "inProgress",
      statusLabel: "In progress",
      tone: "active",
    },
  );
});

test("presents how a command ended and what it took", () => {
  const completed = commandPresentation(
    event("completed", { durationMs: 1_250, exitCode: 0 }),
  );
  const failed = commandPresentation(
    event("completed", { durationMs: 2_400, exitCode: 101 }),
  );
  const declined = commandPresentation(event("declined"));

  assert.deepEqual(
    {
      metadata: completed.metadata,
      status: completed.status,
      statusLabel: completed.statusLabel,
      tone: completed.tone,
    },
    {
      metadata: "1s",
      status: "completed",
      statusLabel: "Completed",
      tone: "neutral",
    },
  );
  assert.equal(failed.metadata, "2s · Exit 101");
  assert.equal(failed.status, "failed");
  assert.equal(failed.statusLabel, "Failed");
  assert.equal(failed.tone, "danger");
  assert.equal(declined.status, "declined");
  assert.equal(declined.statusLabel, "Declined");
  assert.equal(declined.tone, "neutral");
});

test("compares only the derived Command snapshot", () => {
  const first = commandPresentation(event("inProgress"));
  const equivalent = commandPresentation({
    ...event("inProgress"),
    summary: "a transport-only summary changed",
  });
  const printed = commandPresentation(
    event("inProgress", { output: "new output" }),
  );
  const ended = commandPresentation(event("completed", { exitCode: 0 }));

  assert.deepEqual(first, equivalent);
  assert.deepEqual(first, printed, "the output is the dialog's to show");
  assert.notDeepEqual(first, ended);
});
