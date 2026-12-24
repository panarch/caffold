import assert from "node:assert/strict";
import test from "node:test";
import { storeChoice, storedChoice, toggled } from "./bot-choice.js";

const bots = ["pm", "docs", "daily"];

test("turning the last Bot on chooses all of them", () => {
  const without = toggled(null, "docs", bots);
  assert.deepEqual([...without], ["pm", "daily"]);
  assert.equal(toggled(without, "docs", bots), null);
});

test("a Bot with its first schedule joins every Bot and stays out of a chosen few", () => {
  const later = [...bots, "new"];
  assert.deepEqual([...toggled(new Set(["pm"]), "docs", later)], ["pm", "docs"]);
  assert.equal(toggled(new Set(bots), "new", later), null);
});

test("the choice comes back, and what cannot be read shows every Bot", () => {
  let stored;
  globalThis.window = {
    localStorage: { getItem: () => stored, setItem: (_, value) => (stored = value) },
  };

  storeChoice(new Set(["pm"]));
  assert.deepEqual([...storedChoice()], ["pm"]);
  storeChoice(new Set());
  assert.equal(storedChoice().size, 0);
  storeChoice(null);
  assert.equal(storedChoice(), null);

  stored = "{";
  assert.equal(storedChoice(), null);
});
