import assert from "node:assert/strict";
import test from "node:test";

import { replacementKey, userMessageEntry } from "./entries.js";

test("hands a prompt to its component as the text it was typed as", () => {
  for (const event of [promptEvent(), promptEvent({ optimistic: true })]) {
    const entry = userMessageEntry(event);

    assert.equal(entry.kind, "user-message");
    assert.equal(entry.identity, event.id);
    assert.equal(entry.text, "```example\nvalue\n```");
  }
});

test("hands a prompt an agent sent who sent it, and a person's prompt nothing", () => {
  const sentByAgent = {
    type: "task-prompt",
    fromTaskId: "T2",
    requestId: "R2",
    header: '```caffold\ntype = "task-prompt"\n```',
  };
  const sent = userMessageEntry(promptEvent({ text: "Report the version.", sentByAgent }));

  assert.equal(sent.kind, "user-message");
  assert.equal(sent.text, "Report the version.");
  assert.equal(sent.sentByAgent, sentByAgent);
  assert.equal(userMessageEntry(promptEvent()).sentByAgent, null);
});

test("hands a prompt its Task and the file links found in it", () => {
  const fileLinks = [
    {
      target: "src/lib.rs:7",
      href: "/tasks/thread-1/review?nav=files&view=source&file=src%2Flib.rs&line=7",
    },
  ];
  const linked = userMessageEntry({ ...promptEvent(), taskId: "thread-1", fileLinks });

  assert.equal(linked.taskId, "thread-1");
  assert.equal(linked.fileLinks, fileLinks);
  assert.deepEqual(userMessageEntry({ ...promptEvent(), taskId: "thread-1" }).fileLinks, []);
});

test("tells a prompt how far its delivery has got", () => {
  const lines = [{ path: ".caffold/uploads/a/server.log", done: false }];
  const pending = userMessageEntry(
    promptEvent({
      optimistic: true,
      submissionState: "uploading",
      upload: { lines },
    }),
  );
  assert.equal(pending.deliveryState, "uploading");
  assert.deepEqual(pending.uploadLines, lines);

  assert.equal(userMessageEntry(promptEvent()).deliveryState, null);
});

test("hands a prompt's pictures to its component", () => {
  const url = "data:image/png;base64,AAAA";
  const entry = userMessageEntry(
    promptEvent({
      content: [{ type: "image", url, name: "shot.png" }],
    }),
  );

  assert.deepEqual(entry.attachments, [{ src: url, name: "shot.png" }]);
});

test("does not present a history placement anchor as an item timestamp", () => {
  const historyOnly = {
    ...promptEvent(),
    observedMs: null,
  };
  const directlyObserved = {
    ...historyOnly,
    observedMs: 2,
  };

  assert.equal(userMessageEntry(historyOnly).time, "");
  assert.notEqual(userMessageEntry(directlyObserved).time, "");
});

test("the reading key follows folds, then the next or preceding survivor", () => {
  const row = (identity) => ({ identity, eventId: identity, kind: "command" });
  const [a, b, c] = ["a", "b", "c"].map(row);
  const run = { identity: "run", kind: "run-group", events: [{ id: "a" }, { id: "b" }] };
  const work = { ...run, kind: "turn-work", identity: "work" };
  const ack = { identity: "ack", kind: "acknowledged-turn", entries: [a, work] };
  assert.equal(replacementKey([a, b], [run], "b", "b"), "run");
  assert.equal(replacementKey([run], [work], "run", "a"), "work");
  assert.equal(replacementKey([a, b], [ack], "b", "b"), "ack");
  assert.equal(replacementKey([a, b, c], [a, c], "b", "b"), "c");
  assert.equal(replacementKey([a, b, c], [a], "b", "b"), "a");
  assert.equal(replacementKey([a], [], "a", "a"), null);
});

function promptEvent(payload = {}) {
  const type = "user_message";
  return {
    id: `${type}-1`,
    type,
    summary: type,
    payload: {
      text: "```example\nvalue\n```",
      ...payload,
    },
    position: { anchorMs: 1, index: 0 },
  };
}
