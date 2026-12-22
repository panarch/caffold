import assert from "node:assert/strict";
import test, { after } from "node:test";

import { formatModified } from "../../dom.js";
import { PREVIEW_ORIGIN } from "../../../tests/support/preview-file-server.js";
import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./details.js");
const fileDetails = registry.element("caffold-file-details").prototype;
after(() => registry.restore());

// A file's details as its read left them: an empty fact was not read.
function sourceDetails(downloadPath, size = "", modified = "") {
  return {
    name: downloadPath,
    kind: "",
    folder: "src",
    paths: [{ name: "path", label: "Path", path: `/srv/${downloadPath}` }],
    facts: [
      { field: "size", label: "Size", value: size },
      { field: "modified", label: "Modified", value: modified },
    ],
    downloadPath,
  };
}

const LAST_MODIFIED = "Fri, 14 Nov 2025 09:30:05 GMT";

function detailsHost(t, details, values = {}) {
  globalThis.window = { location: new URL(PREVIEW_ORIGIN) };
  t.after(() => {
    delete globalThis.window;
  });
  return elementStandIn(fileDetails, {
    details,
    fetchedSize: "",
    pathsOpen: false,
    requestedFacts: null,
    factsRequest: null,
    ...values,
  });
}

const opening = { newState: "open", currentTarget: null };
const closing = { newState: "closed", currentTarget: null };

test("closed, it folds its paths and forgets what it looked up", async (t) => {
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
  assert.equal(host.requestedFact("size"), "Loading…");
  assert.equal(host.requestedFact("modified"), "Loading…");

  await host.toggle(closing);
  assert.equal(host.pathsOpen, false);
  assert.equal(host.requestedFact("size"), "");
  assert.equal(host.requestedFact("modified"), "");
  assert.equal(requests[0].signal.aborted, true);

  pending.resolve(new Response(null, {
    headers: { "Content-Length": "9", "Last-Modified": LAST_MODIFIED },
  }));
  await opened;
  assert.equal(host.requestedFact("size"), "", "an answer after closing changes nothing");
  assert.equal(host.requestedFact("modified"), "");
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
  assert.equal(host.requestedFact("size"), "0 B");

  old.resolve(new Response(null, { headers: { "Content-Length": "123" } }));
  await first;
  assert.equal(host.requestedFact("size"), "0 B");
});

test("a missing file's error response says neither its size nor when it changed", async (t) => {
  const host = detailsHost(t, sourceDetails("missing.txt"));
  t.mock.method(globalThis, "fetch", async () =>
    new Response(null, {
      status: 404,
      headers: { "Content-Length": "42", "Last-Modified": LAST_MODIFIED },
    }),
  );

  await host.toggle(opening);
  assert.equal(host.requestedFact("size"), "Unknown");
  assert.equal(host.requestedFact("modified"), "Unknown");
});

test("takes when the file changed from the download's Last-Modified, which the preview's own fetch does not carry", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push(init.method);
    return new Response(null, {
      headers: { "Content-Length": "1234", "Last-Modified": LAST_MODIFIED },
    });
  });
  const host = detailsHost(t, sourceDetails("preview.png"), { fetchedSize: "1.2 KB" });

  await host.toggle(opening);
  assert.deepEqual(requests, ["HEAD"]);
  assert.equal(host.requestedFact("modified"), formatModified(Date.parse(LAST_MODIFIED)));
  assert.notEqual(host.requestedFact("modified"), "");
});

test("a download without Last-Modified leaves the time unknown", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    new Response(null, { headers: { "Content-Length": "8" } }),
  );
  const host = detailsHost(t, sourceDetails("unread.bin"));

  await host.toggle(opening);
  assert.equal(host.requestedFact("size"), "8 B");
  assert.equal(host.requestedFact("modified"), "Unknown");
});

test("asks nothing when the read supplied both facts, nor for a change", async (t) => {
  const fetched = t.mock.method(globalThis, "fetch", async () => new Response(null));
  const change = {
    ...sourceDetails(""),
    facts: [{ field: "diff", label: "Diff", value: "vs HEAD" }],
  };

  for (const host of [
    detailsHost(t, sourceDetails("read.txt", "34 B", "Nov 14, 2025, 6:30 PM")),
    detailsHost(t, sourceDetails("preview.png", "", "Nov 14, 2025, 6:30 PM"), { fetchedSize: "1.2 KB" }),
    detailsHost(t, change),
  ]) {
    await host.toggle(opening);
    assert.equal(host.requestedFact("size"), "");
    assert.equal(host.requestedFact("modified"), "");
  }
  assert.equal(fetched.mock.callCount(), 0);
});
