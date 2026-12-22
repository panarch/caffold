import assert from "node:assert/strict";
import test from "node:test";

import { captureUploadRequests } from "#app/tests/support/upload-request.js";
import { PromptUpload } from "./upload.js";

test("progress weighs bytes across files and ignores late progress for a finished file", async (t) => {
  const sent = captureUploadRequests(t);
  const upload = new PromptUpload("Read", [
    { name: "a", file: new Blob(["1234"]) },
    { name: "b", file: new Blob(["567890"]) },
  ]);
  const updates = [];
  const firstFile = Promise.withResolvers();
  const finished = upload.send("task", (progress) => updates.push(progress), (last) => {
    if (!last) firstFile.resolve();
    return true;
  });

  sent[0].progress(2);
  assert.deepEqual(updates, [{ percent: 20, lines: [0.5, 0] }]);
  sent[0].respond(201, {});
  await firstFile.promise;
  assert.deepEqual(upload.progress, { percent: 40, lines: [1, 0] });

  sent[0].progress(1);
  sent[1].progress(3);
  assert.deepEqual(updates, [{ percent: 20, lines: [0.5, 0] }, { percent: 70, lines: [1, 0.5] }]);

  sent[1].respond(201, {});
  assert.equal(await finished, true);
  assert.deepEqual(upload.progress, { percent: 100, lines: [1, 1] });
});

test("a send containing only empty files measures progress by completed files", async (t) => {
  const sent = captureUploadRequests(t);
  const upload = new PromptUpload("", [
    { name: "a", file: new Blob() }, { name: "b", file: new Blob() },
  ]);
  const completions = [];
  const firstFile = Promise.withResolvers();
  const finished = upload.send("task", () => {}, (last) => {
    completions.push([last, upload.progress]);
    if (!last) firstFile.resolve();
    return true;
  });
  assert.deepEqual(upload.progress, { percent: 0, lines: [0, 0] });

  sent[0].respond(201, {});
  await firstFile.promise;
  assert.deepEqual(completions, [[false, { percent: 50, lines: [1, 0] }]]);

  sent[1].respond(201, {});
  assert.equal(await finished, true);
  assert.deepEqual(completions[1], [true, { percent: 100, lines: [1, 1] }]);
});
