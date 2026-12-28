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
    removal: null,
    error: null,
    dialog: {},
    confirm: {},
  });
}

test("modified and non-primary clicks keep the browser's link behavior", (t) => {
  const owner = list();
  const open = t.mock.method(window, "open");
  const preventDefault = t.mock.fn();

  for (const input of [
    { defaultPrevented: true },
    { button: 1 },
    { button: 2 },
    { metaKey: true },
    { ctrlKey: true },
    { altKey: true },
    { shiftKey: true },
  ]) {
    owner.openPreview({ button: 0, preventDefault, ...input });
  }
  assert.equal(preventDefault.mock.callCount(), 0);
  assert.equal(open.mock.callCount(), 0);
});

test("a preview requests one window even when noreferrer returns no handle", (t) => {
  const owner = list();
  const open = t.mock.method(window, "open");
  const preventDefault = t.mock.fn();
  const href = "https://studio.example.ts.net:8459/calendar/";

  owner.openPreview({ button: 0, currentTarget: { href }, preventDefault });

  assert.equal(preventDefault.mock.callCount(), 1);
  assert.equal(open.mock.callCount(), 1);
  assert.deepEqual(open.mock.calls[0].arguments, [href, "_blank", "popup,noreferrer"]);
});

test("only the current row can enter confirmation or start one deletion", () => {
  const owner = list();
  owner.transition("ask", { ...row });
  owner.transition("submit");
  assert.equal(owner.removal, null);
  owner.transition("ask", row);
  owner.transition("settled");
  assert.equal(owner.removal.phase, "confirm");
  owner.transition("cancel");
  assert.equal(owner.removal, null);
  owner.transition("ask", row);
  const deletion = owner.transition("submit");
  assert.equal(deletion.phase, "deleting");
  assert.equal(owner.transition("submit"), undefined);
  owner.transition("cancel");
  owner.transition("ask", row);
  assert.equal(owner.removal, deletion);
  owner.transition("settled");
  assert.equal(owner.removal, null);
});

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

test("a late deletion cannot refresh another conversation", async (t) => {
  const owner = list();
  const pending = Promise.withResolvers();
  const request = t.mock.method(globalThis, "fetch", () => pending.promise);
  owner.transition("ask", row);
  const deletion = owner.removeSelected();
  owner.deactivate();
  owner.path = "/api/tasks/next/previews";
  pending.resolve(Response.json({ previewId: row.previewId, filesRemoved: false }));
  await deletion;
  assert.equal(request.mock.calls.length, 1);
  assert.equal(owner.removal, null);
  assert.equal(owner.error, null);
  assert.equal(owner.rows, null);
});
