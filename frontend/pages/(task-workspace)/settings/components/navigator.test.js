import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./navigator.js");
const navigator = registry.element("caffold-settings-navigator").prototype;
after(() => registry.restore());

test("combines its Settings entries' Action Hints inside the section list", () => {
  const list = {};
  const pulls = [];
  const item = (id) => ({
    actionHintScope(pull) {
      pulls.push(pull);
      return { targets: [{ id }] };
    },
  });
  const items = new Map([
    ["keyboard", item("settings:section:keyboard")],
    ["about", item("settings:section:about")],
  ]);
  const owner = Object.assign(Object.create(navigator), {
    hints: { scope: () => ({ targets: [], mutationRoots: [owner] }) },
    switcher: {
      value: { actionHintScope: () => ({ targets: [{ id: "switcher" }] }) },
    },
    list: { value: list },
    items: { get: (section) => items.get(section) },
    updateItem: { value: undefined },
  });
  const pane = {};

  const scope = owner.actionHintScope({ clipRoots: [pane] });
  assert.deepEqual(
    scope.targets.map(({ id }) => id),
    ["switcher", "settings:section:keyboard", "settings:section:about"],
  );
  assert.deepEqual(pulls, [
    { scopeId: "settings", clipRoots: [pane, list] },
    { scopeId: "settings", clipRoots: [pane, list] },
  ]);

  // A waiting update's entry is drawn first, and its hint comes first.
  owner.updateItem = { value: item("settings:update") };
  pulls.length = 0;
  assert.deepEqual(
    owner.actionHintScope({ clipRoots: [pane] }).targets.map(({ id }) => id),
    [
      "switcher",
      "settings:update",
      "settings:section:keyboard",
      "settings:section:about",
    ],
  );
  assert.deepEqual(pulls[0], { scopeId: "settings", clipRoots: [pane, list] });
});
