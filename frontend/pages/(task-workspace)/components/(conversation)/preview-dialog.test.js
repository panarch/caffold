import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./preview-dialog.js");
const prototype = registry.element("caffold-preview-dialog").prototype;
before(() => {
  globalThis.window = {
    location: { origin: "http://localhost" },
    open: () => null,
    setTimeout,
    clearTimeout,
  };
});
after(() => {
  delete globalThis.window;
  registry.restore();
});

const row = {
  previewId: "6372ad50-48da-4ba3-a689-b0228e4a33ef",
  title: "Calendar",
  description: "",
  url: null,
};

function list() {
  return elementStandIn(prototype, {
    rows: [row],
    path: "/api/bots/first/previews",
    error: null,
    dialog: {},
    list: {},
  });
}

test("only an open list reads again when the detail count changes", () => {
  // Exercise the actual setter. elementStandIn replaces reactive properties.
  const owner = Object.create(prototype);
  owner.requestUpdate = () => {};
  owner.dialog = { value: { open: false } };
  const calls = [];
  owner.refresh = () => calls.push(owner.previewCount);
  owner.previewCount = 1;
  owner.dialog.value.open = true;
  owner.previewCount = 1;
  owner.previewCount = 2;
  owner.previewCount = 0;
  owner.dialog.value.open = false;
  owner.previewCount = 3;
  assert.deepEqual(calls, [2, 0]);
});

test("an old read cannot replace a new conversation's empty list", async (t) => {
  const owner = list();
  const old = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", (url) =>
    url.pathname.includes("first")
      ? old.promise
      : Promise.resolve(Response.json([])),
  );
  const pending = owner.refresh();
  owner.deactivate();
  owner.path = "/api/tasks/next/previews";
  await owner.refresh();
  old.resolve(Response.json([row]));
  await pending;
  assert.deepEqual(owner.rows, []);
});
