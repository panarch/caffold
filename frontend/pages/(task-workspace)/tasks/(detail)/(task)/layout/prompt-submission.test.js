import assert from "node:assert/strict";
import test from "node:test";

import { captureUploadRequests } from "#app/tests/support/upload-request.js";
import { TaskConversations } from "./conversation.js";
import { PromptSubmissions } from "./prompt-submission.js";

test("an uploading Task refuses another send before starting its files", async (t) => {
  const { submissions, uploads, http, conversations } = captureSubmissions(t);
  const first = [];
  const firstSend = submissions.submit({
    threadId: "task", prompt: "First", attachments: [{ name: "one", file: new Blob() }],
    options: { activeTurnId: null },
  }, (result) => first.push(result));
  const firstId = conversations.events("task")[0].id;
  const duplicate = [];
  await submissions.submit({
    threadId: "task", prompt: "Second", attachments: [{ name: "two", file: new Blob() }],
    options: { activeTurnId: null },
  }, (result) => duplicate.push(result));
  assert.equal(duplicate.length, 1);
  assert.equal(duplicate[0].status, "rejected");
  assert.match(duplicate[0].error.message, /already being submitted/);
  assert.equal(uploads.length, 1);
  assert.deepEqual(http, []);
  assert.deepEqual(conversations.events("task").map((event) => event.id), [firstId]);
  uploads[0].respond(201, {});
  await firstSend;
  assert.deepEqual(first, [{ status: "accepted" }]);
});

test("stopping after the last file answers keeps its queued completion out of the next send", async (t) => {
  const { submissions, uploads, http, conversations, view } = captureSubmissions(t);
  const attachment = { name: "log.txt", file: new Blob(["abcd"]) };
  const first = [];
  const firstSend = submissions.submit(
    { threadId: "task", prompt: "First", attachments: [attachment], options: { activeTurnId: null } }, (result) => first.push(result),
  );
  const firstId = conversations.events("task")[0].id;
  uploads[0].progress(2);
  assert.deepEqual(view.progress, [[firstId, { percent: 50, lines: [0.5] }]]);
  uploads[0].respond(201, {});
  // The transfer answered, but its promise continuation has not run yet.
  submissions.stopUpload("task");
  assert.deepEqual(first, [{ status: "rejected", error: null }]);
  assert.deepEqual(conversations.events("task"), []);

  const second = [];
  const secondSend = submissions.submit(
    { threadId: "task", prompt: "Second", attachments: [attachment], options: { activeTurnId: null } }, (result) => second.push(result),
  );
  const secondId = conversations.events("task")[0].id;
  uploads[0].progress(4);
  await firstSend;
  assert.deepEqual(view.progress, [[firstId, { percent: 50, lines: [0.5] }], [firstId, null]]);
  assert.equal(submissions.isUploading("task"), true);
  assert.deepEqual(conversations.events("task").map((event) => event.id), [secondId]);
  assert.deepEqual(http, [{ method: "DELETE", path: uploads[0].url.slice(0, -"/log.txt".length) }]);

  uploads[1].respond(201, {});
  await secondSend;
  assert.deepEqual(second, [{ status: "accepted" }]);
  assert.deepEqual(first, [{ status: "rejected", error: null }]);
  assert.deepEqual(http.map(({ method }) => method), ["DELETE", "POST"]);
  assert.match(http[1].body.prompt, /^Second\n/);
  assert.equal(submissions.isUploading("task"), false);
  assert.equal(submissions.hasPending("task"), true);
});

test("an old file's refusal cannot withdraw its replacement or report that Task absent", async (t) => {
  const { submissions, uploads, http, view } = captureSubmissions(t);
  const attachment = { name: "log.txt", file: new Blob(["log"]) };
  const first = [];
  const firstSend = submissions.submit(
    { threadId: "task", prompt: "First", attachments: [attachment], options: { activeTurnId: null } }, (result) => first.push(result),
  );
  uploads[0].respond(404, { error: { code: "task_not_found", message: "Task unavailable" } });
  submissions.stopUpload("task");
  const second = [];
  const secondSend = submissions.submit(
    { threadId: "task", prompt: "Second", attachments: [attachment], options: { activeTurnId: null } }, (result) => second.push(result),
  );
  await firstSend;
  assert.deepEqual(first, [{ status: "rejected", error: null }]);
  assert.deepEqual(second, []);
  assert.deepEqual(view.failures, []);
  assert.equal(submissions.isUploading("task"), true);
  assert.deepEqual(http.map(({ method }) => method), ["DELETE"]);
  uploads[1].respond(201, {});
  await secondSend;
  assert.deepEqual(second, [{ status: "accepted" }]);
});

test("a concurrent send of identical words keeps its own row when the POST identifies ours", async (t) => {
  const { submissions, conversations } = captureSubmissions(t);
  const send = submissions.submit({
    threadId: "task", prompt: "Continue", attachments: [], options: { activeTurnId: "turn" },
  }, () => {});
  const [local] = submissions.visibleEvents("task");
  assert.equal(local.payload.submissionState, "sending");

  const other = {
    id: "from-another-client", threadId: "task", type: "user_message",
    payload: { text: "Continue", turnId: "turn", itemId: "different-item" },
    position: { anchorMs: 100, index: 1 },
  };
  conversations.applyEvent({ threadId: "task", event: other, eventRevision: 1 });
  const otherTurn = {
    ...other, id: "from-another-turn",
    payload: { ...other.payload, turnId: "previous", itemId: "accepted" },
    position: { anchorMs: 90, index: 1 },
  };
  conversations.applyEvent({ threadId: "task", event: otherTurn, eventRevision: 2 });
  const ours = {
    ...other, id: "from-this-client",
    payload: { ...other.payload, itemId: "accepted" },
    position: { anchorMs: 100, index: 2 },
  };
  conversations.applyEvent({ threadId: "task", event: ours, eventRevision: 3 });
  assert.deepEqual(submissions.visibleEvents("task"), [local]);

  await send;
  assert.deepEqual(submissions.visibleEvents("task"), [otherTurn, other, { ...ours, promptRowId: local.id }]);
});

function captureSubmissions(t) {
  const uploads = captureUploadRequests(t);
  const originalWindow = globalThis.window;
  globalThis.window = { location: { origin: "http://localhost" } };
  t.after(() => {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });
  const http = [];
  t.mock.method(globalThis, "fetch", async (url, { method, body }) => {
    http.push({ method, path: url.pathname, ...(body && { body: JSON.parse(body) }) });
    return Response.json({ threadId: "task", turnId: "turn", userMessageId: "accepted" });
  });
  const view = { progress: [], failures: [] };
  const conversations = new TaskConversations();
  const submissions = new PromptSubmissions(conversations, {
    progress: (id, value) => view.progress.push([id, value]),
    changed() {},
    holdTurnChoices() {},
    reportFailure: (_threadId, error) => view.failures.push(error),
  });
  return { submissions, uploads, http, conversations, view };
}
