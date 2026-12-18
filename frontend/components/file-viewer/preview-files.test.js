import assert from "node:assert/strict";
import test from "node:test";

import { fileServer, PREVIEW_ORIGIN } from "../../tests/support/preview-file-server.js";
import { PreviewFiles } from "./preview-files.js";

function address(path, route = "document") {
  return `${PREVIEW_ORIGIN}/api/${route}?${new URLSearchParams({ path })}`;
}

test("hands the first document read to its renderer immediately and keeps it on an unchanged check", async (t) => {
  const server = fileServer(t, { "guide.pdf": { text: "first", version: "v1" } });
  server.holding = true;
  const changed = t.mock.fn();
  const previews = new PreviewFiles(changed);
  const url = address("guide.pdf");

  previews.showDocument(url, true);
  const first = previews.document;
  assert.equal(first.newerCopy, false);
  assert.ok(first.file instanceof Promise);
  previews.showDocument(url, false);
  assert.equal(previews.document, first);
  server.letThrough();
  assert.equal(await (await first.file).text(), "first");
  assert.deepEqual(server.requests, ["guide.pdf"]);

  previews.showDocument(url, true);
  assert.equal(previews.slots.file.phase, "rechecking");
  await t.waitFor(() => assert.equal(previews.slots.file.phase, "shown"));
  assert.equal(previews.document, first);
  assert.equal(previews.size, 5);
  assert.equal(changed.mock.callCount(), 1);
  assert.deepEqual(server.requests, ["guide.pdf", "guide.pdf"]);
});

test("publishes the new document Blob when a check names another version", async (t) => {
  const files = { "newer.pdf": { text: "old", version: "v1" } };
  fileServer(t, files);
  const changed = t.mock.fn();
  const previews = new PreviewFiles(changed);
  const url = address("newer.pdf");
  previews.showDocument(url, false);
  await previews.document.file;

  files["newer.pdf"] = { text: "replacement", version: "v2" };
  previews.showDocument(url, true);
  await t.waitFor(() => assert.equal(previews.document.newerCopy, true));

  assert.equal(await previews.document.file.text(), "replacement");
  assert.equal(previews.size, 11);
  assert.deepEqual(changed.mock.calls.map((call) => call.arguments), [["file"], ["file"]]);
});

test("replaces a document without an ETag on every successful check", async (t) => {
  const files = { "unversioned.pdf": { text: "first" } };
  fileServer(t, files);
  const previews = new PreviewFiles(() => {});
  const url = address("unversioned.pdf");
  previews.showDocument(url, false);
  await previews.document.file;

  files["unversioned.pdf"].text = "second";
  previews.showDocument(url, true);
  await t.waitFor(() => assert.equal(previews.document.newerCopy, true));
  const second = previews.document;
  assert.equal(await second.file.text(), "second");

  previews.showDocument(url, true);
  await t.waitFor(() => assert.notEqual(previews.document, second));
  assert.equal(await previews.document.file.text(), "second");
});

test("hands a video the address of the version its first byte names, and a newer address once the version changes", async (t) => {
  const previousWindow = globalThis.window;
  globalThis.window = { location: { origin: PREVIEW_ORIGIN } };
  t.after(() => {
    globalThis.window = previousWindow;
  });
  let version = "v1";
  const ranges = [];
  t.mock.method(globalThis, "fetch", async (_url, { headers }) => {
    ranges.push(headers.Range);
    return new Response("v", {
      status: 206,
      headers: { "Content-Range": "bytes 0-0/2048", ETag: `"${version}"` },
    });
  });
  const changed = t.mock.fn();
  const previews = new PreviewFiles(changed);
  const url = address("clip.webm");

  previews.showVideo(url, false);
  const first = previews.video;
  assert.equal(first.newerCopy, false);
  assert.equal(await first.address, `${url}&version=v1`);
  await t.waitFor(() => assert.equal(previews.size, 2048));

  previews.showVideo(url, true);
  await t.waitFor(() => assert.equal(previews.slots.file.phase, "shown"));
  assert.equal(previews.video, first);

  version = "v2";
  previews.showVideo(url, true);
  await t.waitFor(() => assert.equal(previews.video.newerCopy, true));
  assert.equal(previews.video.address, `${url}&version=v2`);
  assert.deepEqual(ranges, ["bytes=0-0", "bytes=0-0", "bytes=0-0"]);
  assert.equal(changed.mock.callCount(), 2);
});

test("rechecks requested during the first read or a recheck coalesce into one following read", async (t) => {
  const server = fileServer(t, { "queued.pdf": { text: "copy", version: "v1" } });
  const previews = new PreviewFiles(() => {});
  const url = address("queued.pdf");
  server.holding = true;
  previews.showDocument(url, false);
  previews.showDocument(url, true);
  previews.showDocument(url, true);
  await t.waitFor(() => assert.equal(server.requests.length, 1));
  assert.equal(previews.slots.file.phase, "reading");

  server.letThrough();
  await t.waitFor(() => assert.equal(previews.slots.file.phase, "shown"));
  assert.deepEqual(server.requests, ["queued.pdf", "queued.pdf"]);

  server.holding = true;
  previews.showDocument(url, true);
  previews.showDocument(url, true);
  previews.showDocument(url, true);
  await t.waitFor(() => assert.equal(server.requests.length, 3));
  assert.equal(previews.slots.file.phase, "rechecking");
  server.letThrough();
  await t.waitFor(() => assert.equal(previews.slots.file.phase, "shown"));
  assert.equal(server.requests.length, 4);
});

test("the renderer receives the first failure and reopening starts a fresh read", async (t) => {
  const files = { "retry.pdf": { text: "available", version: "v1", failing: true } };
  const server = fileServer(t, files);
  const previews = new PreviewFiles(() => {});
  const url = address("retry.pdf");

  previews.showDocument(url, false);
  await assert.rejects(previews.document.file);
  assert.equal(previews.slots.file.phase, "failed");

  files["retry.pdf"].failing = false;
  previews.showDocument(url, true);
  assert.equal(previews.document.newerCopy, false);
  assert.equal(await (await previews.document.file).text(), "available");
  assert.deepEqual(server.requests, ["retry.pdf", "retry.pdf"]);
});

test("a failed recheck retains the copy, drops queued reads, and permits a later check", async (t) => {
  const files = { "kept.pdf": { text: "kept", version: "v1" } };
  const server = fileServer(t, files);
  const previews = new PreviewFiles(() => {});
  const url = address("kept.pdf");
  previews.showDocument(url, false);
  const first = previews.document;
  await first.file;

  files["kept.pdf"].failing = true;
  server.holding = true;
  previews.showDocument(url, true);
  previews.showDocument(url, true);
  server.letThrough();
  await t.waitFor(() => assert.equal(previews.slots.file.phase, "shown"));
  assert.equal(previews.document, first);
  assert.equal(server.requests.length, 2);

  files["kept.pdf"] = { text: "next", version: "v2" };
  previews.showDocument(url, true);
  await t.waitFor(() => assert.equal(previews.document.newerCopy, true));
  assert.equal(await previews.document.file.text(), "next");
});

test("replacing or releasing a picture revokes its URL exactly once", async (t) => {
  const files = { "picture.png": { text: "old", version: "v1", type: "image/png" } };
  fileServer(t, files);
  const revoke = t.mock.method(URL, "revokeObjectURL");
  const previews = new PreviewFiles(() => {});
  const url = address("picture.png", "image");

  previews.showImage("file", url, false);
  assert.deepEqual(previews.picture("file"), { status: "loading" });
  await t.waitFor(() => assert.equal(previews.picture("file").status, "fetched"));
  const original = previews.picture("file");
  assert.match(original.url, /^blob:/);
  assert.equal(original.bytes, 3);

  previews.showImage("file", url, true);
  await t.waitFor(() => assert.equal(previews.slots.file.phase, "shown"));
  assert.equal(previews.picture("file"), original);
  assert.equal(revoke.mock.callCount(), 0);

  files["picture.png"] = { text: "newer", version: "v2", type: "image/png" };
  previews.showImage("file", url, true);
  await t.waitFor(() => assert.notEqual(previews.picture("file"), original));
  const replacement = previews.picture("file");
  assert.equal(replacement.bytes, 5);
  assert.notEqual(replacement.url, original.url);
  assert.deepEqual(revoke.mock.calls[0].arguments, [original.url]);

  previews.retain([]);
  previews.release("file");
  assert.equal(previews.picture("file"), null);
  assert.deepEqual(revoke.mock.calls.map((call) => call.arguments), [[original.url], [replacement.url]]);
});

test("switching files and releasing a slot cancel their reads even when the transport answers late", async (t) => {
  const files = {
    "old.pdf": { text: "discarded", version: "v1" },
    "new.pdf": { text: "selected", version: "v2" },
    "later.pdf": { text: "released", version: "v3" },
  };
  const server = fileServer(t, files);
  const changed = t.mock.fn();
  const previews = new PreviewFiles(changed);
  server.holding = true;
  previews.showDocument(address("old.pdf"), false);
  const old = previews.document;
  await t.waitFor(() => assert.equal(server.requests.length, 1));

  previews.showDocument(address("new.pdf"), false);
  const selected = previews.document;
  await assert.rejects(old.file, { name: "AbortError" });
  server.letThrough();
  assert.equal(await (await selected.file).text(), "selected");
  assert.equal(previews.document, selected);

  server.holding = true;
  previews.showDocument(address("later.pdf"), false);
  const released = previews.document;
  await t.waitFor(() => assert.equal(server.requests.length, 3));
  previews.release("file");
  server.letThrough();
  await assert.rejects(released.file, { name: "AbortError" });
  assert.equal(previews.document, null);
  assert.equal(previews.size, null);
  assert.equal(changed.mock.callCount(), 1);
});

test("releasing one comparison side leaves the other side's shared read active", async (t) => {
  const oid = "a".repeat(40);
  const server = fileServer(t, { [oid]: { text: "picture", version: oid, type: "image/png" } });
  const changed = t.mock.fn();
  const previews = new PreviewFiles(changed);
  const url = `${PREVIEW_ORIGIN}/api/git/blob?oid=${oid}`;
  server.holding = true;
  previews.showImage("before", url, false);
  previews.showImage("after", url, false);
  await t.waitFor(() => assert.deepEqual(server.requests, [oid]));

  previews.retain(["after"]);
  server.letThrough();
  await t.waitFor(() => assert.equal(previews.picture("after").status, "fetched"));
  assert.equal(previews.picture("before"), null);
  assert.equal(previews.picture("after").bytes, 7);
  assert.deepEqual(server.requests, [oid]);
  assert.deepEqual(changed.mock.calls.map((call) => call.arguments), [["after"]]);
  previews.retain([]);
});
