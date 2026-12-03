import assert from "node:assert/strict";
import test, { after } from "node:test";

import { PREVIEW_ORIGIN } from "../../../tests/support/preview-file-server.js";
import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./details.js");
const fileDetails = registry.element("caffold-file-details").prototype;
after(() => registry.restore());

function sourceDetails(downloadPath, size = "") {
  return {
    name: downloadPath,
    kind: "",
    folder: "src",
    paths: [{ name: "path", label: "Path", path: `/srv/${downloadPath}` }],
    facts: [{ field: "size", label: "Size", value: size }],
    downloadPath,
  };
}

function detailsHost(t, details, values = {}) {
  globalThis.window = { location: new URL(PREVIEW_ORIGIN) };
  t.after(() => {
    delete globalThis.window;
  });
  return elementStandIn(fileDetails, {
    details,
    fetchedSize: "",
    pathsOpen: false,
    requestedSize: "",
    sizeRequest: null,
    ...values,
  });
}

const opening = { newState: "open", currentTarget: null };
const closing = { newState: "closed", currentTarget: null };

test("closed, it folds its paths and forgets a size it looked up", async (t) => {
  const host = detailsHost(t, sourceDetails("a.bin"));
  const pending = Promise.withResolvers();
  const requests = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    requests.push(init);
    return pending.promise;
  });

  const opened = host.toggle(opening);
  host.togglePaths();
  assert.equal(host.pathsOpen, true);
  assert.equal(host.requestedSize, "Loading…");

  await host.toggle(closing);
  assert.equal(host.pathsOpen, false);
  assert.equal(host.requestedSize, "");
  assert.equal(requests[0].signal.aborted, true);

  pending.resolve(new Response(null, { headers: { "Content-Length": "9" } }));
  await opened;
  assert.equal(host.requestedSize, "", "an answer after closing changes nothing");
});

test("a size read that finishes after other details opened cannot replace their size", async (t) => {
  const host = detailsHost(t, sourceDetails("old.bin"));
  const old = Promise.withResolvers();
  const requests = [];
  t.mock.method(globalThis, "fetch", (url, init) => {
    requests.push({ path: new URL(url).searchParams.get("path"), ...init });
    return requests.length === 1
      ? old.promise
      : Promise.resolve(new Response(null, { headers: { "Content-Length": "0" } }));
  });

  const first = host.toggle(opening);
  await host.toggle(closing);
  host.details = sourceDetails("empty.bin");
  await host.toggle(opening);
  assert.equal(requests[1].path, "empty.bin");
  assert.equal(requests[1].method, "HEAD");
  assert.equal(host.requestedSize, "0 B");

  old.resolve(new Response(null, { headers: { "Content-Length": "123" } }));
  await first;
  assert.equal(host.requestedSize, "0 B");
});

test("a missing file's error response length is unavailable as a file size", async (t) => {
  const host = detailsHost(t, sourceDetails("missing.txt"));
  t.mock.method(globalThis, "fetch", async () =>
    new Response(null, { status: 404, headers: { "Content-Length": "42" } }),
  );
  await host.toggle(opening);
  assert.equal(host.requestedSize, "Unknown");
});

test("asks for no size the read or the preview supplied, nor for a change", async (t) => {
  const fetched = t.mock.method(globalThis, "fetch", async () => new Response(null));
  const change = {
    ...sourceDetails(""),
    facts: [{ field: "diff", label: "Diff", value: "vs HEAD" }],
  };
  for (const host of [
    detailsHost(t, sourceDetails("read.txt", "34 B")),
    detailsHost(t, sourceDetails("preview.png"), { fetchedSize: "1.2 KB" }),
    detailsHost(t, change),
  ]) {
    await host.toggle(opening);
    assert.equal(host.requestedSize, "");
  }
  assert.equal(fetched.mock.callCount(), 0);
});
