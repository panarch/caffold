import assert from "node:assert/strict";
import test from "node:test";

import { conversationEntries, conversationEventEntry } from "./entries.js";

test("hands the turn in progress what it is doing and since when", () => {
  const task = activeTask();
  const turnStarted = turnEvent("turn-started", "turn_started", 1, {
    status: "inProgress",
  });
  const compactionStarted = turnEvent(
    "turn-1:context-compaction-1",
    "context_compaction",
    2,
    {
      itemId: "context-compaction-1",
      status: "inProgress",
    },
  );
  const running = conversationEntries([turnStarted, compactionStarted], task);
  assert.deepEqual(running.activeTurn, {
    identity: "active-turn:thread-1:turn-1",
    turnId: "turn-1",
    startedMs: 1,
    state: "Compacting context…",
  });
  const compactionCompleted = {
    ...compactionStarted,
    summary: "Context compacted",
    payload: { ...compactionStarted.payload, status: "completed" },
  };
  const completed = conversationEntries([turnStarted, compactionCompleted], task);
  assert.equal(completed.activeTurn.state, "Thinking");
});

test("only a Task offers local file links to Review", () => {
  const answer = {
    ...messageEvent("assistant_message", { text: "[File](sample.txt)" }),
    threadId: "thread-1",
    fileLinks: [
      {
        eventId: "assistant_message-1",
        linkId: 0,
        target: "sample.txt",
        status: "resolved",
        taskRelativePath: "sample.txt",
      },
    ],
  };
  const bot = conversationEntries([answer], { botId: "bot-1" });
  assert.equal(bot.entries[0].event.payload.text, "[File](sample.txt)");
  assert.deepEqual(bot.entries[0].event.fileLinks, []);

  const task = conversationEntries([answer], {});
  assert.equal(task.entries[0].event.fileLinks[0].target, "sample.txt");
});

test("hands a prompt to its component as the text it was typed as", () => {
  for (const event of [
    messageEvent("user_message"),
    messageEvent("user_message", { optimistic: true }),
  ]) {
    const entry = conversationEventEntry(event, {});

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
  const sent = conversationEventEntry(
    messageEvent("user_message", { text: "Report the version.", sentByAgent }),
    {},
  );

  assert.equal(sent.kind, "user-message");
  assert.equal(sent.text, "Report the version.");
  assert.equal(sent.sentByAgent, sentByAgent);
  assert.equal(
    conversationEventEntry(messageEvent("user_message"), {}).sentByAgent,
    null,
  );
});

test("hands a prompt its Task and the file links found in it", () => {
  const fileLinks = [
    {
      eventId: "user_message-1",
      linkId: 0,
      target: "src/lib.rs:7",
      status: "resolved",
      path: "src/lib.rs",
      taskRelativePath: "src/lib.rs",
      line: 7,
    },
  ];
  const linked = conversationEventEntry(
    { ...messageEvent("user_message"), threadId: "thread-1", fileLinks },
    {},
  );

  assert.equal(linked.threadId, "thread-1");
  assert.equal(linked.fileLinks, fileLinks);
  assert.deepEqual(
    conversationEventEntry(
      { ...messageEvent("user_message"), threadId: "thread-1" },
      {},
    ).fileLinks,
    [],
  );
});

test("tells a prompt how far its delivery has got", () => {
  const lines = [{ path: ".caffold/uploads/a/server.log", done: false }];
  const pending = conversationEventEntry(
    messageEvent("user_message", {
      optimistic: true,
      submissionState: "uploading",
      upload: { lines },
    }),
    {},
  );
  assert.equal(pending.deliveryState, "uploading");
  assert.deepEqual(pending.uploadLines, lines);

  assert.equal(
    conversationEventEntry(messageEvent("user_message"), {}).deliveryState,
    null,
  );
});

test("hands a prompt's pictures to its component", () => {
  const url = "data:image/png;base64,AAAA";
  const entry = conversationEventEntry(
    messageEvent("user_message", {
      content: [{ type: "image", url, name: "shot.png" }],
    }),
    {},
  );

  assert.deepEqual(entry.attachments, [{ src: url, name: "shot.png" }]);
});

test("shows a generated picture through the message attachment list", () => {
  const event = {
    id: "image-1",
    threadId: "thread-1",
    type: "generated_image",
    summary: "Generated image",
    payload: { itemId: "image-item", available: true },
    position: { anchorMs: 1, index: 0 },
  };
  const entry = conversationEventEntry(event, {});

  assert.equal(entry.kind, "generated-image");
  assert.deepEqual(entry.attachments, [{
    src: "/api/tasks/thread-1/generated-images/image-item",
    name: "Generated image.png",
  }]);
  assert.equal(
    conversationEventEntry({
      ...event,
      payload: { ...event.payload, available: false },
    }, {}).kind,
    "status",
  );
});

test("keeps a Thinking disclosure by the event it shows", () => {
  const entry = conversationEventEntry(
    turnEvent("thread-1:turn-1:reasoning-1", "reasoning", 2, {
      itemId: "reasoning-1",
      content: ["Inspect the planner diff."],
    }),
    activeTask(),
  );

  assert.equal(entry.kind, "thinking");
  assert.equal(entry.state, "active");
  assert.equal(entry.disclosureKey, `thinking:${entry.identity}`);
  assert.equal(entry.text, "Inspect the planner diff.");
});

test("hands the message component the phase its placement decided", () => {
  assert.equal(
    conversationEventEntry(
      messageEvent("assistant_message", { phase: "final" }),
      {},
      { messagePhase: "final" },
    ).phase,
    "final",
  );
  assert.equal(
    conversationEventEntry(
      messageEvent("assistant_message", { phase: "progress" }),
      {},
      { messagePhase: "progress" },
    ).phase,
    "progress",
  );
});

test("does not present a history placement anchor as an item timestamp", () => {
  const historyOnly = {
    ...messageEvent("user_message"),
    observedMs: null,
  };
  const directlyObserved = {
    ...historyOnly,
    observedMs: 2,
  };

  assert.equal(conversationEventEntry(historyOnly, {}).time, "");
  assert.notEqual(conversationEventEntry(directlyObserved, {}).time, "");
});

test("conversation position alone does not change which entry draws a message", () => {
  const message = messageEvent("assistant_message", { phase: "final" });
  const entryAt = (position) => {
    const { kind, identity, phase } = conversationEventEntry(
      { ...message, position },
      {},
    );
    return { kind, identity, phase };
  };

  assert.deepEqual(
    entryAt({ anchorMs: 20, index: 0 }),
    entryAt({ anchorMs: 30, index: 1 }),
  );
});

test("a pending approval stays visible beside the command it is asking about", () => {
  // Codex names the item its approval is about, and announces that item in the
  // same breath. Both belong on screen: the command is what will run, and the
  // approval is the only thing a person can press.
  const identity = { itemId: "exec-1" };
  const command = turnEvent("thread-1:turn-1:exec-1", "command_execution", 2, {
    ...identity,
    command: "/bin/zsh -lc 'open -a TextEdit'",
    cwd: "src",
    status: "inProgress",
  });
  const approval = turnEvent("approval_requested:401", "approval_requested", 1, {
    ...identity,
    threadId: "thread-1",
    approvalId: "401",
    title: "Command approval requested",
    command: "/bin/zsh -lc 'open -a TextEdit'",
    cwd: "src",
    decisions: ["allow", "denyAndStop"],
  });

  for (const events of [[approval, command], [command, approval]]) {
    const { entries } = conversationEntries(events, activeTask(), [approval]);
    const approvals = entries.find((entry) => entry.kind === "approvals");

    assert.deepEqual(
      approvals?.requests.map((request) => request.approvalId),
      ["401"],
      "a pending approval must mount its owner however its item was ordered",
    );
    assert.ok(
      entries.some((entry) => entry.kind === "command"),
      "the approval card must survive beside its own command item",
    );
  }
});

test("a running tool call is a row of its own, not a status chip", () => {
  // While the turn runs, its work is drawn one entry at a time; only after the
  // turn ends does it collapse into work details. A tool call has to be the
  // same thing on both, or the conversation changes shape underneath a reader
  // at the moment the turn finishes.
  const running = turnEvent("thread-1:turn-1:tool-1", "tool_call", 2, {
    itemId: "tool-1",
    name: "mcp__caffold__read_note",
    status: "inProgress",
    input: { noteId: "n-1" },
    result: [],
  });

  const [entry] = conversationEntries([running], activeTask()).entries;

  assert.equal(entry.kind, "tool-call");
  assert.equal(entry.event, running, "the row reads the event it stands for");
  assert.equal(entry.identity, "item:thread-1:turn-1:tool-1");
});

test("a context compaction and a settled approval hand their event to the capsule", () => {
  const compaction = turnEvent("thread-1:turn-1:compaction-1", "context_compaction", 2, {
    itemId: "compaction-1",
    status: "inProgress",
  });
  const approval = turnEvent("thread-1:turn-1:approval-1", "approval_resolved", 3, {
    approvalId: "approval-1",
  });

  const { entries } = conversationEntries([compaction, approval], activeTask());

  assert.deepEqual(
    entries.map(({ kind, event }) => ({ kind, event })),
    [
      { kind: "status", event: compaction },
      { kind: "status", event: approval },
    ],
  );
});

test("other work is a card under the agent's own name for it", () => {
  const running = turnEvent("thread-1:turn-1:work-1", "other_work", 2, {
    itemId: "work-1",
    name: "Viewing an image",
    status: "inProgress",
  });
  const failed = turnEvent("thread-1:turn-1:work-2", "other_work", 3, {
    itemId: "work-2",
    name: "Web search",
    status: "failed",
  });
  const unnamed = turnEvent("thread-1:turn-1:work-3", "other_work", 4, {
    itemId: "work-3",
    status: "completed",
  });

  const { entries } = conversationEntries([running, failed, unnamed], activeTask());

  assert.deepEqual(
    entries
      .filter((entry) => entry.kind === "tool")
      .map(({ label, text, tone }) => ({ label, text, tone })),
    [
      { label: "Viewing an image", text: "Status: inProgress", tone: "neutral" },
      { label: "Web search", text: "Status: failed", tone: "danger" },
      { label: "Other work", text: "Status: completed", tone: "neutral" },
    ],
  );
});

test("an agent failure is an error card, not the agent talking", () => {
  // The harness wrote this where an answer would have been. Drawn as a
  // message bubble, "API Error: ..." reads as the agent's answer to what was
  // asked; drawn as an error card, it reads as the turn failing to run.
  const failure = turnEvent("thread-1:turn-1:item-1", "agent_failure", 2, {
    text: "API Error: Connection refused",
  });

  const [entry] = conversationEntries([failure], activeTask()).entries;

  assert.equal(entry.kind, "tool", "a failure must not wear the agent's own bubble");
  assert.equal(entry.tone, "danger");
  assert.equal(entry.label, "Error");
  assert.equal(entry.text, "API Error: Connection refused");
});

test("a completed turn shows its failure beside the messages, not folded away", () => {
  // The two ways this was lost while being built: classified as work, the
  // failure folded into the collapsed work details; classified as nothing,
  // the completed-turn assembly dropped it entirely.
  const idleTask = {
    id: "thread-1",
    threadId: "thread-1",
    threadStatus: { type: "idle" },
  };
  const prompt = turnEvent("thread-1:turn-1:prompt", "user_message", 1, {
    itemId: "prompt",
    text: "Reply with the single word: ok.",
  });
  const failure = turnEvent("thread-1:turn-1:item-1", "agent_failure", 2, {
    itemId: "item-1",
    text: "API Error: Connection refused",
  });
  const ended = turnEvent("thread-1:turn-1:end", "turn_completed", 3, {
    status: "failed",
  });

  const { entries } = conversationEntries([prompt, failure, ended], idleTask);

  assert.ok(
    entries.some(
      (entry) =>
        entry.kind === "tool" &&
        entry.tone === "danger" &&
        entry.text === "API Error: Connection refused",
    ),
  );
  assert.ok(
    !entries.some(
      (entry) => entry.kind === "turn-work" && entry.events.includes(failure),
    ),
    "the failure must not need work details expanded to be seen",
  );
});

test("a completed background turn renders its answer without a user message", () => {
  const idleTask = {
    id: "thread-1",
    threadId: "thread-1",
    threadStatus: { type: "idle" },
  };
  const answer = turnEvent(
    "thread-1:background-turn:answer",
    "assistant_message",
    2,
    {
      turnId: "background-turn",
      itemId: "answer",
      text: "The background build is done.",
      phase: "final",
    },
  );
  const ended = turnEvent(
    "thread-1:background-turn:end",
    "turn_completed",
    3,
    {
      turnId: "background-turn",
      status: "completed",
      origin: { type: "backgroundTask", taskId: "task-1" },
    },
  );

  const { entries } = conversationEntries([answer, ended], idleTask);

  assert.deepEqual(entries.map(({ kind }) => kind), ["assistant-message"]);
  assert.equal(entries[0].event.payload.text, "The background build is done.");
});

test("hands the final answer the turn's own completion time", () => {
  // Codex times items live and stops timing them in the history it returns
  // after a restart. The turn keeps its own completion time either way.
  const idleTask = {
    id: "thread-1",
    threadId: "thread-1",
    threadStatus: { type: "idle" },
  };
  const answer = turnEvent("thread-1:turn-1:msg-2", "assistant_message", 3, {
    itemId: "msg-2",
    text: "Done.",
    phase: "final",
  });
  const ended = {
    ...turnEvent("thread-1:turn-1:end", "turn_completed", 4, {
      status: "completed",
    }),
    observedMs: 1_800_000_000_000,
  };

  const [final] = conversationEntries([answer, ended], idleTask).entries;

  assert.equal(final.turnCompletedMs, 1_800_000_000_000);
  assert.equal(
    conversationEventEntry(messageEvent("assistant_message"), {}).turnCompletedMs,
    null,
    "a message outside a completed turn is handed no turn time to stand in",
  );
});

test("a running turn folds finished commands in a row into one entry", () => {
  const first = commandEvent("a", 2, "completed");
  const hidden = turnEvent("thread-1:turn-1:started", "turn_started", 3, {
    status: "inProgress",
  });
  const second = commandEvent("b", 4, "failed");
  const running = commandEvent("c", 5, "inProgress");
  const message = turnEvent("thread-1:turn-1:message", "assistant_message", 6, {
    itemId: "message",
    phase: "progress",
    text: "Checking one more thing.",
  });
  const lone = commandEvent("d", 7, "completed");

  const { entries } = conversationEntries(
    [first, hidden, second, running, message, lone],
    activeTask(),
  );
  const identity = "command-group:item:thread-1:turn-1:a";

  assert.deepEqual(entries.map(({ kind }) => kind), [
    "run-group",
    "command",
    "assistant-message",
    "command",
  ]);
  assert.deepEqual(entries[0], {
    kind: "run-group",
    identity,
    eventId: "a",
    runKind: "command",
    events: [first, second],
  });
  assert.deepEqual(
    entries
      .filter(({ kind }) => kind === "command")
      .map(({ identity }) => identity),
    ["item:thread-1:turn-1:c", "item:thread-1:turn-1:d"],
  );
});

test("a running turn folds finished tool calls in a row into their own entry", () => {
  const firstCommand = commandEvent("a", 2, "completed");
  const secondCommand = commandEvent("b", 3, "completed");
  const firstCall = toolCallEvent("c", 4, "completed");
  const secondCall = toolCallEvent("d", 5, "failed");
  const running = toolCallEvent("e", 6, "inProgress");

  const { entries } = conversationEntries(
    [firstCommand, secondCommand, firstCall, secondCall, running],
    activeTask(),
  );

  assert.deepEqual(entries.map(({ kind }) => kind), [
    "run-group",
    "run-group",
    "tool-call",
  ]);
  assert.equal(entries[0].runKind, "command");
  assert.deepEqual(entries[1], {
    kind: "run-group",
    identity: "tool-call-group:item:thread-1:turn-1:c",
    eventId: "c",
    runKind: "tool-call",
    events: [firstCall, secondCall],
  });
});

test("a pending approval keeps the commands on either side apart", () => {
  const before = commandEvent("a", 2, "completed");
  const approval = turnEvent("approval_requested:401", "approval_requested", 3, {
    itemId: "b",
    threadId: "thread-1",
    approvalId: "401",
    title: "Command approval requested",
    command: "rm -rf build",
    decisions: ["allow", "denyAndStop"],
  });
  const after = commandEvent("c", 4, "completed");

  const kinds = conversationEntries(
    [before, approval, after],
    activeTask(),
    [approval],
  ).entries.map(({ kind }) => kind);

  assert.ok(!kinds.includes("run-group"));
  assert.equal(kinds.filter((kind) => kind === "command").length, 2);
});

test("hands Work Details the finished turn's work between its prompt and answer", () => {
  const idleTask = {
    id: "thread-1",
    threadId: "thread-1",
    threadStatus: { type: "idle" },
  };
  const prompt = turnEvent("prompt", "user_message", 1, {
    text: "Run the checks.",
  });
  const first = commandEvent("a", 2, "completed");
  const thinking = emptyThinking("thinking", 3);
  const second = commandEvent("b", 4, "failed");
  const call = toolCallEvent("read-log", 5, "completed");
  const answer = turnEvent("final", "assistant_message", 6, {
    phase: "final",
    text: "One check failed.",
  });
  const end = turnEvent("end", "turn_completed", 7, { status: "completed" });

  const { entries } = conversationEntries(
    [prompt, first, thinking, second, call, answer, end],
    idleTask,
  );

  assert.deepEqual(entries.map(({ kind }) => kind), [
    "user-message",
    "turn-work",
    "assistant-message",
  ]);
  assert.deepEqual(entries[1].events, [first, thinking, second, call]);
});

test("keeps only the opening prompt outside finished work, even with no commands", () => {
  const prompt = turnEvent("prompt", "user_message", 1, {
    text: "Summarize the report.",
  });
  const firstSteer = turnEvent("short", "user_message", 2, {
    text: "Keep it short.",
  });
  const secondSteer = turnEvent("language", "user_message", 3, {
    text: "In Korean.",
  });
  const answer = turnEvent("answer", "assistant_message", 4, {
    text: "Done.", phase: "final",
  });

  const { entries } = conversationEntries([prompt, firstSteer, secondSteer, answer], null);

  assert.deepEqual(entries.map(({ kind }) => kind), [
    "user-message", "turn-work", "assistant-message",
  ]);
  assert.equal(entries[0].eventId, prompt.id);
  assert.deepEqual(entries[1].events, [firstSteer, secondSteer]);
  assert.equal(entries[2].eventId, answer.id);
});

test("a message steering a background turn folds with its work even without an opening prompt", () => {
  const start = turnEvent("start", "turn_started", 1, {
    origin: { type: "backgroundTask" },
  });
  const steer = turnEvent("steer", "user_message", 2, {
    text: "Also check the log.",
  });
  const check = commandEvent("log", 3, "completed");
  const end = turnEvent("end", "turn_interrupted", 4, { status: "interrupted" });

  const { entries } = conversationEntries([start, steer, check, end], null);

  assert.deepEqual(entries.map(({ kind }) => kind), ["turn-work"]);
  assert.deepEqual(entries[0].events, [steer, check]);
});

test("a running turn folds the empty thinking between its commands into the group", () => {
  // How a Claude turn arrives: an empty thinking block before each command.
  const opening = emptyThinking("t1", 2);
  const first = commandEvent("a", 3, "completed");
  const between = emptyThinking("t2", 4);
  const second = commandEvent("b", 5, "completed");
  const closing = emptyThinking("t3", 6);
  const running = commandEvent("c", 7, "inProgress");

  const { entries } = conversationEntries(
    [opening, first, between, second, closing, running],
    activeTask(),
  );

  assert.deepEqual(entries.map(({ kind }) => kind), [
    "run-group",
    "command",
  ]);
  // The group stands where its first entry stood, under that entry's id.
  assert.equal(entries[0].eventId, "t1");
  assert.equal(entries[0].identity, "command-group:item:thread-1:turn-1:a");
  assert.deepEqual(entries[0].events, [
    opening,
    first,
    between,
    second,
    closing,
  ]);
});

function emptyThinking(itemId, anchorMs) {
  return turnEvent(itemId, "reasoning", anchorMs, {
    itemId,
    summary: [],
    content: [""],
  });
}

function commandEvent(itemId, anchorMs, status) {
  return {
    ...turnEvent(itemId, "command_execution", anchorMs, {
      itemId,
      command: `check ${itemId}`,
      status,
    }),
    threadId: "thread-1",
  };
}

function toolCallEvent(itemId, anchorMs, status) {
  return {
    ...turnEvent(itemId, "tool_call", anchorMs, {
      itemId,
      name: `read_note_${itemId}`,
      status,
    }),
    threadId: "thread-1",
  };
}

function activeTask() {
  return {
    id: "thread-1",
    threadId: "thread-1",
    threadStatus: { type: "active", activeFlags: [] },
    activeTurn: { id: "turn-1", startedAtMs: 1 },
  };
}

function turnEvent(id, type, anchorMs, payload) {
  return {
    id,
    threadId: "thread-1",
    type,
    summary: type,
    payload: { turnId: "turn-1", ...payload },
    position: { anchorMs, index: 0 },
  };
}

function messageEvent(type, payload = {}) {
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
