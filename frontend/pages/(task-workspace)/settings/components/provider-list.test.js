import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./provider-list.js");
const { prototype } = registry.element("caffold-settings-provider-list");
after(() => registry.restore());

function setup(row, { chosen = "" } = {}) {
  return elementStandIn(prototype, { chosen }).setup({ id: "openai", ...row });
}

test("a row says whether its key is saved, and asks for it only when it is the one in use", () => {
  const described = (saved, options) => {
    const { status, needed = false, action } = setup({ key: { saved } }, options);
    return [status, needed, action];
  };
  assert.deepEqual(described(false), ["No key", false, "Add key"]);
  assert.deepEqual(described(false, { chosen: "openai" }), ["Add a key to use it", true, "Add key"]);
  assert.deepEqual(described(true, { chosen: "openai" }), ["Key saved", false, "Manage key"]);
});

test("a row has no status or button until it is known whether its key is saved", () => {
  assert.equal(setup({ key: {} }), undefined);
});

test("a row without a key says what its page gave it", () => {
  const given = { status: "Downloaded", action: "Delete model", icon: "Trash2" };
  assert.equal(setup({ setup: given }), given);
  assert.equal(setup({}), undefined);
});

test("a dialog whose close arrives late leaves the one opened since alone", () => {
  const opened = { provider: "gemini", removing: false };
  const sent = [];
  const list = elementStandIn(prototype, {
    managed: opened,
    dispatchEvent: (event) => sent.push(event.type),
  });

  list.leaveKey({ provider: "openai", removing: false });
  assert.equal(list.managed, opened);
  assert.deepEqual(sent, []);

  list.leaveKey(opened);
  assert.equal(list.managed, null);
  assert.deepEqual(sent, ["caffold:settings-key-close"]);
});
