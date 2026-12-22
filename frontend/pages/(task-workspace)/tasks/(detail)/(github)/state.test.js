import assert from "node:assert/strict";
import test from "node:test";
import { applyDisplayLocale, displayLocale } from "#app/localization.js";
import { githubStateLabel } from "./state.js";

test("known GitHub states follow the display language and new values keep the server's text", (t) => {
  const initial = displayLocale();
  t.after(() => applyDisplayLocale(initial));
  applyDisplayLocale("en");
  assert.equal(githubStateLabel("CHANGES_REQUESTED"), "CHANGES_REQUESTED");

  applyDisplayLocale("ko");
  assert.equal(githubStateLabel("CHANGES_REQUESTED"), "변경 요청됨");
  assert.equal(githubStateLabel("MERGED"), "병합됨");
  assert.equal(githubStateLabel("FUTURE_REVIEW"), "FUTURE_REVIEW");
});
