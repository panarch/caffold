import assert from "node:assert/strict";
import test from "node:test";

import { conversationEventEntry } from "./event-rows.js";

const options = { active: false, filePathPresentationBase: "" };

test("shows a generated picture through the message attachment list", () => {
  const event = {
    id: "image-1",
    taskId: "thread-1",
    type: "generated_image",
    summary: "Generated image",
    payload: { itemId: "image-item", available: true },
    position: { anchorMs: 1, index: 0 },
  };
  const entry = conversationEventEntry(event, options);

  assert.equal(entry.kind, "generated-image");
  assert.deepEqual(entry.attachments, [
    {
      src: "/api/tasks/thread-1/generated-images/image-item",
      name: "Generated image.png",
    },
  ]);

  assert.equal(
    conversationEventEntry(
      {
        ...event,
        payload: { ...event.payload, available: false },
      },
      options,
    ).kind,
    "status",
  );
});

test("keeps a Thinking disclosure by the event it shows", () => {
  const entry = conversationEventEntry(
    {
      id: "reasoning-1",
      taskId: "thread-1",
      type: "reasoning",
      payload: { turnId: "turn-1", itemId: "reasoning-1", content: ["Inspect the planner diff."] },
    },
    { ...options, active: true },
  );

  assert.equal(entry.kind, "thinking");
  assert.equal(entry.state, "active");
  assert.equal(entry.disclosureKey, `thinking:${entry.identity}`);
  assert.equal(entry.text, "Inspect the planner diff.");
});

test("hands the message component the phase its placement decided", () => {
  assert.equal(
    conversationEventEntry(answerEvent({ phase: "progress" }), { ...options, messagePhase: "final" })
      .phase,
    "final",
  );
  assert.equal(
    conversationEventEntry(answerEvent({ phase: "final" }), { ...options, messagePhase: "progress" })
      .phase,
    "progress",
  );
});

test("conversation position alone does not change which entry draws a message", () => {
  const message = answerEvent({ phase: "final" });
  const entryAt = (position) => {
    const { kind, identity, phase } = conversationEventEntry({ ...message, position }, options);
    return { kind, identity, phase };
  };

  assert.deepEqual(entryAt({ anchorMs: 20, index: 0 }), entryAt({ anchorMs: 30, index: 1 }));
});

function answerEvent(payload = {}) {
  const type = "assistant_message";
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
