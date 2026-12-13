import assert from "node:assert/strict";
import test from "node:test";
import { HeldTurnChoices } from "./held-turn-choices.js";

test("only the settings that catch up release a confirmed turn's choices", () => {
  const choices = new HeldTurnChoices();
  assert.equal(choices.forSettings("a", 1), "none");

  choices.hold("a", 3);
  assert.equal(choices.forSettings("a", 2), "hold");
  assert.equal(choices.forSettings("a", 3), "release");
  assert.equal(choices.forSettings("a", 3), "none");
});

test("settings already shown and a turn without a revision can release immediately", () => {
  const choices = new HeldTurnChoices();
  assert.equal(choices.forSettings("a", 5), "none");
  choices.hold("a", 3);
  assert.equal(choices.forSettings("a", 5), "release");

  choices.hold("a", null);
  assert.equal(choices.forSettings("a"), "release");
  assert.equal(choices.forSettings("a"), "none");
});

test("a later confirmed turn replaces the held revision for its own Task", () => {
  const choices = new HeldTurnChoices();
  choices.hold("a", 3);
  choices.hold("b", 2);
  choices.hold("a", 5);
  assert.equal(choices.forSettings("a", 3), "hold");
  assert.equal(choices.forSettings("b", 2), "release");
  assert.equal(choices.forSettings("a", 5), "release");
});

test("a new session baseline lets its Task's next settings release an existing hold", () => {
  const choices = new HeldTurnChoices();
  choices.restartRevision("a");
  assert.equal(choices.forSettings("a", 1), "none");

  choices.hold("a", 8);
  choices.hold("b", 9);
  choices.restartRevision("a");
  assert.equal(choices.forSettings("a", 1), "release");
  assert.equal(choices.forSettings("b", 1), "hold");
});

test("resetting a Composer forgets its hold and disposing all Composers forgets the rest", () => {
  const choices = new HeldTurnChoices();
  choices.hold("a", 3);
  choices.hold("b", 5);
  choices.forget("a");
  assert.equal(choices.forSettings("a", 3), "none");
  assert.equal(choices.forSettings("b", 1), "hold");

  choices.hold("c", 4);
  choices.clear();
  assert.equal(choices.forSettings("b", 5), "none");
  assert.equal(choices.forSettings("c", 4), "none");
});
