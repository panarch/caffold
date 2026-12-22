import assert from "node:assert/strict";
import test from "node:test";

import {
  idleTimeoutValue,
  updateOutcomeMessage,
  usageWindowLabel,
  usageWindowValue,
} from "./display.js";

test("usage windows read in this page's words, and unknown kinds in their own", () => {
  assert.equal(usageWindowLabel({ kind: "session" }), "Session");
  assert.equal(usageWindowLabel({ kind: "weekly_all" }), "Weekly");
  assert.equal(
    usageWindowLabel({ kind: "weekly_scoped", model: "Fable" }),
    "Weekly · Fable",
    "a scoped window is named by its model",
  );
  assert.equal(
    usageWindowLabel({ kind: "monthly_novel" }),
    "monthly_novel",
    "a kind this page does not know is shown as the agent named it",
  );
});

test("a window says how much is used and when it lets go", () => {
  const window = {
    kind: "session",
    percent: 4.4,
    resetsAt: "2026-08-22T12:30:00+00:00",
  };

  const value = usageWindowValue(window, () => "21:30");

  assert.equal(value, "4% used · resets 21:30");
});

test("a window with no reset time still says what is used", () => {
  assert.equal(usageWindowValue({ percent: 15 }, () => ""), "15% used");
  assert.equal(
    usageWindowValue({ percent: 15, resetsAt: "not-a-time" }, () => ""),
    "15% used",
    "a reset nobody can read costs the reset, not the row",
  );
});

test("a short idle timeout never reads as no timeout at all", () => {
  assert.equal(idleTimeoutValue(45), "45s");
  assert.equal(idleTimeoutValue(600), "10 min");
});

test("an update that changed the version names both versions and the restart", () => {
  assert.equal(
    updateOutcomeMessage({
      status: "updated",
      previousVersion: "2.1.352",
      installedVersion: "2.1.353",
      restarted: true,
      message: "Successfully updated from 2.1.352 to version 2.1.353",
    }),
    "Updated Claude Code from 2.1.352 to 2.1.353. The Claude runtime restarted; conversations continue on the new version as their Tasks are opened.",
  );
});

test("an update that installed nothing keeps Claude's line and says whether sessions moved", () => {
  const cases = [
    {
      restarted: false,
      message: "Claude Code is up to date (2.1.353)",
      said: "Claude Code is up to date (2.1.353)",
    },
    {
      restarted: true,
      message: "Claude Code is up to date (2.1.353)",
      said: "Claude Code is up to date (2.1.353)\nThe Claude runtime restarted so open sessions use Claude Code 2.1.353.",
    },
    {
      restarted: false,
      message: "",
      said: "Claude Code 2.1.353 is installed.",
    },
    {
      restarted: true,
      message: "",
      said: "Claude Code 2.1.353 is installed.\nThe Claude runtime restarted so open sessions use Claude Code 2.1.353.",
    },
  ];

  for (const { restarted, message, said } of cases) {
    assert.equal(
      updateOutcomeMessage({
        status: "noUpdate",
        previousVersion: "2.1.353",
        installedVersion: "2.1.353",
        restarted,
        message,
      }),
      said,
    );
  }
});
