import assert from "node:assert/strict";
import test from "node:test";

import { ConversationTimeline } from "./timeline.js";

test("hands the turn in progress what it is doing and since when", () => {
  const timeline = new ConversationTimeline();
  const task = activeTask();
  const turnStarted = turnEvent("turn-started", "turn_started", 1, {
    status: "inProgress",
  });
  const compactionStarted = turnEvent("turn-1:context-compaction-1", "context_compaction", 2, {
    itemId: "context-compaction-1",
    status: "inProgress",
  });

  const running = timeline.read([turnStarted, compactionStarted], task, false);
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
  const completed = timeline.read([turnStarted, compactionCompleted], task, false);
  assert.equal(completed.activeTurn.state, "Thinking");
});

test("an answer keeps the file destinations its owner supplied", () => {
  const fileLinks = [{ target: "files/t.pdf", href: "/bots/a/files?file=t.pdf" }];
  const answer = {
    ...messageEvent("assistant_message", { text: "[File](files/t.pdf)" }),
    fileLinks,
  };
  const { entries } = new ConversationTimeline().read([answer], { ...idleTask(), botId: "a" }, false);
  assert.equal(entries[0].event.fileLinks, fileLinks);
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
    taskId: "thread-1",
    approvalId: "401",
    reviewed: { provider: "OpenAI", concern: 1, allows: false },
    title: "Command approval requested",
    command: "/bin/zsh -lc 'open -a TextEdit'",
    cwd: "src",
    decisions: ["allow", "denyAndStop"],
  });

  for (const events of [
    [approval, command],
    [command, approval],
  ]) {
    const { entries } = new ConversationTimeline().read(events, activeTask(), false);
    assert.deepEqual(
      entries.map((row) => row.kind),
      events.map((event) => (event === approval ? "approvals" : "command")),
    );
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

test("targeted approvals keep parallel commands together without needing the requests", () => {
  const first = commandEvent("first", 1, "failed");
  const retry = commandEvent("retry", 2, "completed");
  const parallel = commandEvent("parallel", 4, "failed");
  retry.payload.command = first.payload.command;

  const events = [
    first,
    retry,
    approval("retry", 3),
    parallel,
    approval("parallel", 5),
  ];
  const timeline = new ConversationTimeline();

  const live = timeline.read(events, activeTask(), false);
  assert.deepEqual(live.entries.map((row) => row.kind), ["run-group"]);
  assert.deepEqual(live.entries[0].events, [first, retry, parallel]);

  const end = turnEvent("end", "turn_completed", 6, { status: "completed" });
  const folded = timeline.read([...events, end], idleTask(), false);
  assert.deepEqual(folded.entries[0].events, [first, retry, parallel]);
});

test("a decision in output still counts toward the duration of a turn with no end event", () => {
  const command = commandEvent("attempt", 1000, "completed");
  const final = turnEvent("message", "assistant_message", 2000, { phase: "final", text: "Done" });
  const events = [command, final, approval("attempt", 5000)];
  const [work] = new ConversationTimeline().read(events, idleTask(), false).entries;

  assert.equal(work.kind, "turn-work");
  assert.equal(work.label, "Worked for 4s");
  assert.deepEqual(work.events, [command]);
});

test("untargeted approvals and answers from a person keep their capsules", () => {
  const command = commandEvent("attempt", 1, "completed");
  const request = turnEvent("ask", "approval_requested", 2, { approvalId: "a-3", itemId: "attempt" });
  const resolved = approval("attempt", 3);
  const answer = (fields) => ({ ...resolved, payload: { ...resolved.payload, ...fields } });

  const cases = {
    "older result with request": [command, request, answer({ targetItemId: undefined })],
    "unknown target": [command, answer({ targetItemId: null })],
    "blank target": [command, answer({ targetItemId: " " })],
    "human answer": [command, answer({ reviewed: null })],
    "denied": [command, answer({ outcome: "deny", reviewed: null })],
    "expired": [command, answer({ outcome: "expired", reviewed: null })],
  };

  for (const [reason, events] of Object.entries(cases)) {
    const result = new ConversationTimeline().read(events, activeTask(), false);
    const status = result.entries.find((row) => row.kind === "status");
    assert.equal(status?.event, events.at(-1), reason);
  }
});

test("a targeted automatic approval never gets a capsule before or without its command", () => {
  const command = commandEvent("attempt", 1, "completed");
  const resolved = approval("attempt", 2);
  const timeline = new ConversationTimeline();
  const read = (events) => timeline.read(events, activeTask(), false).entries;

  assert.deepEqual(read([resolved]), []);
  assert.deepEqual(read([command, resolved]).map((row) => row.kind), ["command"]);
  assert.deepEqual(read([resolved]), []);

  const end = turnEvent("end", "turn_completed", 3, { status: "completed" });
  assert.deepEqual(timeline.read([resolved, end], idleTask(), false).entries, []);

  const tool = toolCallEvent("attempt", 1, "completed");
  const [work] = timeline.read([tool, resolved, end], idleTask(), false).entries;
  assert.deepEqual(work.events, [tool]);
});

test("a decision without a target stays visible when the turn folds", () => {
  const resolved = approval(null, 2);
  const end = turnEvent("end", "turn_completed", 3, { status: "completed" });
  const [work] = new ConversationTimeline().read([resolved, end], idleTask(), false).entries;

  assert.deepEqual(work.events, [resolved]);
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

  const [entry] = new ConversationTimeline().read([running], activeTask(), false).entries;

  assert.equal(entry.kind, "tool-call");
  assert.equal(entry.event, running, "the row reads the event it stands for");
  assert.equal(entry.identity, "item:thread-1:turn-1:tool-1");
});

test("a context compaction, a wait and a settled approval hand their event to the capsule", () => {
  const compaction = turnEvent("thread-1:turn-1:compaction-1", "context_compaction", 2, {
    itemId: "compaction-1",
    status: "inProgress",
  });
  const wait = turnEvent("thread-1:turn-1:wait-1", "wait", 3, {
    itemId: "wait-1",
    status: "inProgress",
    requestedMs: 30_000,
  });
  const approval = turnEvent("thread-1:turn-1:approval-1", "approval_resolved", 4, {
    approvalId: "approval-1",
  });

  const { entries } = new ConversationTimeline().read([compaction, wait, approval], activeTask(), false);

  assert.deepEqual(
    entries.map(({ kind, event }) => ({ kind, event })),
    [
      { kind: "status", event: compaction },
      { kind: "status", event: wait },
      { kind: "status", event: approval },
    ],
  );
});

test("other work is a card under the agent's own name for it", () => {
  const running = turnEvent("thread-1:turn-1:work-1", "other_work", 2, {
    itemId: "work-1",
    name: "Working with a subagent",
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

  const { entries } = new ConversationTimeline().read([running, failed, unnamed], activeTask(), false);

  assert.deepEqual(
    entries
      .filter((entry) => entry.kind === "tool")
      .map(({ label, text, tone }) => ({ label, text, tone })),
    [
      { label: "Working with a subagent", text: "Status: inProgress", tone: "neutral" },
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

  const [entry] = new ConversationTimeline().read([failure], activeTask(), false).entries;

  assert.equal(entry.kind, "tool", "a failure must not wear the agent's own bubble");
  assert.equal(entry.tone, "danger");
  assert.equal(entry.label, "Error");
  assert.equal(entry.text, "API Error: Connection refused");
});

test("a completed turn shows its failure beside the messages, not folded away", () => {
  // The two ways this was lost while being built: classified as work, the
  // failure folded into the collapsed work details; classified as nothing,
  // the completed-turn assembly dropped it entirely.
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

  const { entries } = new ConversationTimeline().read([prompt, failure, ended], idleTask(), false);

  assert.ok(
    entries.some(
      (entry) =>
        entry.kind === "tool" &&
        entry.tone === "danger" &&
        entry.text === "API Error: Connection refused",
    ),
  );
  assert.ok(
    !entries.some((entry) => entry.kind === "turn-work" && entry.events.includes(failure)),
    "the failure must not need work details expanded to be seen",
  );
});

test("a completed background turn renders its answer without a user message", () => {
  const answer = turnEvent("thread-1:background-turn:answer", "assistant_message", 2, {
    turnId: "background-turn",
    itemId: "answer",
    text: "The background build is done.",
    phase: "final",
  });
  const ended = turnEvent("thread-1:background-turn:end", "turn_completed", 3, {
    turnId: "background-turn",
    status: "completed",
    origin: { type: "backgroundTask", taskId: "task-1" },
  });

  const { entries } = new ConversationTimeline().read([answer, ended], idleTask(), false);

  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ["assistant-message"],
  );
  assert.equal(entries[0].event.payload.text, "The background build is done.");
});

test("hands the final answer the turn's own completion time", () => {
  // Codex times items live and stops timing them in the history it returns
  // after a restart. The turn keeps its own completion time either way.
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

  const [final] = new ConversationTimeline().read([answer, ended], idleTask(), false).entries;

  assert.equal(final.turnCompletedMs, 1_800_000_000_000);
  assert.equal(
    new ConversationTimeline().read([messageEvent("assistant_message")], idleTask(), false).entries[0]
      .turnCompletedMs,
    null,
    "a message outside a completed turn is handed no turn time to stand in",
  );
});

test("a running turn folds consecutive commands into one entry as they start", () => {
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

  const { entries } = new ConversationTimeline().read(
    [first, hidden, second, running, message, lone],
    activeTask(),
    false,
  );
  const identity = "command-group:item:thread-1:turn-1:a";

  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ["run-group", "assistant-message", "command"],
  );
  assert.deepEqual(entries[0], {
    kind: "run-group",
    identity,
    eventId: "a",
    runKind: "command",
    events: [first, second, running],
  });
  assert.deepEqual(
    entries.filter(({ kind }) => kind === "command").map(({ identity }) => identity),
    ["item:thread-1:turn-1:d"],
  );
});

test("a running turn groups tool calls separately from commands as they start", () => {
  const firstCommand = commandEvent("a", 2, "completed");
  const secondCommand = commandEvent("b", 3, "completed");
  const firstCall = toolCallEvent("c", 4, "completed");
  const secondCall = toolCallEvent("d", 5, "failed");
  const running = toolCallEvent("e", 6, "inProgress");

  const { entries } = new ConversationTimeline().read(
    [firstCommand, secondCommand, firstCall, secondCall, running],
    activeTask(),
    false,
  );

  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ["run-group", "run-group"],
  );
  assert.equal(entries[0].runKind, "command");
  assert.deepEqual(entries[1], {
    kind: "run-group",
    identity: "tool-call-group:item:thread-1:turn-1:c",
    eventId: "c",
    runKind: "tool-call",
    events: [firstCall, secondCall, running],
  });
});

test("a call without a result stays separate when live status is unavailable", () => {
  const finished = toolCallEvent("a", 2, "completed");
  const pending = toolCallEvent("b", 3, "inProgress");
  const { entries } = new ConversationTimeline().read([finished, pending], activeTask(), true);

  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ["tool-call", "tool-call"],
  );
});

test("a pending approval keeps the commands on either side apart", () => {
  const before = commandEvent("a", 2, "completed");
  const approval = turnEvent("approval_requested:401", "approval_requested", 3, {
    itemId: "b",
    taskId: "thread-1",
    approvalId: "401",
    title: "Command approval requested",
    command: "rm -rf build",
    decisions: ["allow", "denyAndStop"],
  });
  const after = commandEvent("c", 4, "inProgress");

  const kinds = new ConversationTimeline()
    .read([before, approval, after], activeTask(), false)
    .entries.map(({ kind }) => kind);

  assert.ok(!kinds.includes("run-group"));
  assert.equal(kinds.filter((kind) => kind === "command").length, 2);
});

test("hands Work Details the finished turn's work between its prompt and answer", () => {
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

  const { entries } = new ConversationTimeline().read(
    [prompt, first, thinking, second, call, answer, end],
    idleTask(),
    false,
  );

  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ["user-message", "turn-work", "assistant-message"],
  );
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
    text: "Done.",
    phase: "final",
  });

  const { entries } = new ConversationTimeline().read(
    [prompt, firstSteer, secondSteer, answer],
    idleTask(),
    false,
  );

  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ["user-message", "turn-work", "assistant-message"],
  );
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

  const { entries } = new ConversationTimeline().read([start, steer, check, end], idleTask(), false);

  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ["turn-work"],
  );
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

  const { entries } = new ConversationTimeline().read(
    [opening, first, between, second, closing, running],
    activeTask(),
    false,
  );

  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ["run-group"],
  );
  // The group stands where its first entry stood, under that entry's id.
  assert.equal(entries[0].eventId, "t1");
  assert.equal(entries[0].identity, "command-group:item:thread-1:turn-1:a");
  assert.deepEqual(entries[0].events, [opening, first, between, second, closing, running]);
});

test("folds a finished turn that only acknowledged an agent's prompt into a row named by that prompt", () => {
  const prompt = turnEvent("prompt", "user_message", 1, {
    text: "The board changed.",
    sentByAgent: TASK_PROMPT,
  });
  const check = commandEvent("board", 2, "completed");
  const answer = turnEvent("answer", "assistant_message", 3, {
    phase: "final",
    text: "[ACK]",
  });
  const end = turnEvent("end", "turn_completed", 4, { status: "completed" });

  const { entries } = new ConversationTimeline().read([prompt, check, answer, end], idleTask(), false);

  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ["acknowledged-turn"],
  );
  assert.equal(entries[0].turnId, "turn-1");
  assert.equal(entries[0].prompt.eventId, prompt.id);
  assert.equal(entries[0].prompt.sentByAgent, TASK_PROMPT);
  assert.deepEqual(
    entries[0].entries.map(({ kind }) => kind),
    ["user-message", "turn-work", "assistant-message"],
  );
});

test("folds the same turn live, with its answer marked final, and reloaded, without a phase", () => {
  // Claude marks the answer final as it streams; the transcript it reloads
  // from says nothing about phase.
  const turn = (answer) => [
    turnEvent("prompt", "user_message", 1, {
      text: "A turn finished.",
      sentByAgent: TASK_TURN_EVENT,
    }),
    turnEvent("answer", "assistant_message", 2, answer),
    turnEvent("end", "turn_completed", 3, { status: "completed" }),
  ];

  const live = new ConversationTimeline().read(
    turn({ phase: "final", text: "[ACK]" }),
    idleTask(),
    false,
  );
  const reloaded = new ConversationTimeline().read(turn({ text: "[ACK]\n" }), idleTask(), false);

  assert.deepEqual(
    live.entries.map(({ kind }) => kind),
    ["acknowledged-turn"],
  );
  assert.deepEqual(
    reloaded.entries.map(({ identity }) => identity),
    live.entries.map(({ identity }) => identity),
  );
});

test("keeps a turn unfolded unless it finished acknowledging a prompt nobody typed", () => {
  const prompt = (sentByAgent) =>
    turnEvent("prompt", "user_message", 1, {
      text: "Check the board.",
      sentByAgent,
    });

  const answer = (text, extra = {}) =>
    turnEvent("answer", "assistant_message", 3, {
      phase: "final",
      text,
      ...extra,
    });

  const end = (status) => turnEvent("end", "turn_completed", 4, { status });

  const cases = {
    "a person's prompt": [prompt(undefined), answer("[ACK]"), end("completed")],
    "a person writing during the turn": [
      prompt(TASK_PROMPT),
      turnEvent("steer", "user_message", 2, { text: "Also tell me." }),
      answer("[ACK]"),
      end("completed"),
    ],
    "a notice within a person's turn": [
      prompt(undefined),
      turnEvent("notice", "user_message", 2, {
        text: "A turn finished.",
        sentByAgent: TASK_TURN_EVENT,
      }),
      answer("[ACK]"),
      end("completed"),
    ],
    "two notices in one turn": [
      prompt(TASK_PROMPT),
      turnEvent("notice", "user_message", 2, {
        text: "A turn finished.",
        sentByAgent: TASK_TURN_EVENT,
      }),
      answer("[ACK]"),
      end("completed"),
    ],
    "a failed turn": [prompt(TASK_PROMPT), answer("[ACK]"), end("failed")],
    "an interrupted turn": [prompt(TASK_PROMPT), answer("[ACK]"), end("interrupted")],
    "a turn with no end": [prompt(TASK_PROMPT), answer("[ACK]")],
    "a turn with no answer": [prompt(TASK_PROMPT), end("completed")],
    "an answer without brackets": [prompt(TASK_PROMPT), answer("ACK"), end("completed")],
    "an answer in other words": [prompt(TASK_PROMPT), answer("확인했어"), end("completed")],
    "[ACK] inside a sentence": [
      prompt(TASK_PROMPT),
      answer("[ACK] The board is up to date."),
      end("completed"),
    ],
    "only a progress message": [
      prompt(TASK_PROMPT),
      answer("[ACK]", { phase: "progress" }),
      end("completed"),
    ],
    "suggested prompts": [
      prompt(TASK_PROMPT),
      answer("[ACK]", { suggestedPrompts: ["Open the board"] }),
      end("completed"),
    ],
    "a failed Task's event": [
      prompt({ ...TASK_TURN_EVENT, kind: "failed" }),
      answer("[ACK]"),
      end("completed"),
    ],
    "a worktree follow-up": [
      prompt({
        type: "worktree-continuation",
        instruction: "Go on.",
        header: HEADER,
      }),
      answer("[ACK]"),
      end("completed"),
    ],
    "a browser input result": [
      prompt({
        type: "browser-secret-result",
        requestId: "R1",
        status: "applied",
        fromTaskId: "T2",
        header: HEADER,
      }),
      answer("[ACK]"),
      end("completed"),
    ],
    "an agent failure": [
      prompt(TASK_PROMPT),
      turnEvent("failure", "agent_failure", 2, { text: "API Error" }),
      answer("[ACK]"),
      end("completed"),
    ],
    "a generated picture": [
      prompt(TASK_PROMPT),
      turnEvent("picture", "generated_image", 2, { itemId: "picture" }),
      answer("[ACK]"),
      end("completed"),
    ],
  };

  for (const [name, events] of Object.entries(cases)) {
    const { entries } = new ConversationTimeline().read(events, idleTask(), false);

    assert.ok(!entries.some(({ kind }) => kind === "acknowledged-turn"), `${name} folded`);
  }
});

test("keeps a turn holding a pending approval unfolded", () => {
  const prompt = turnEvent("prompt", "user_message", 1, {
    text: "Run the release.",
    sentByAgent: SCHEDULE_PROMPT,
  });
  const approval = turnEvent("approval", "approval_requested", 2, {
    approvalId: "approval-1",
  });
  const answer = turnEvent("answer", "assistant_message", 3, {
    phase: "final",
    text: "[ACK]",
  });
  const end = turnEvent("end", "turn_completed", 4, { status: "completed" });

  const { entries } = new ConversationTimeline().read(
    [prompt, approval, answer, end],
    idleTask(),
    false,
  );

  assert.ok(entries.some(({ kind }) => kind === "approvals"));
  assert.ok(!entries.some(({ kind }) => kind === "acknowledged-turn"));
});

test("folds only the acknowledged one of three notices from a Task, in place", () => {
  const notice = (turnId, anchorMs, answerText) => [
    turnEvent(`${turnId}:prompt`, "user_message", anchorMs, {
      turnId,
      text: "A turn finished.",
      sentByAgent: TASK_TURN_EVENT,
    }),
    turnEvent(`${turnId}:answer`, "assistant_message", anchorMs + 1, {
      turnId,
      phase: "final",
      text: answerText,
    }),
    turnEvent(`${turnId}:end`, "turn_completed", anchorMs + 2, {
      turnId,
      status: "completed",
    }),
  ];

  const { entries } = new ConversationTimeline().read(
    [
      ...notice("turn-1", 1, "The build broke; I opened an issue."),
      ...notice("turn-2", 10, "[ACK]"),
      ...notice("turn-3", 20, "The release is out."),
    ],
    idleTask(),
    false,
  );

  assert.deepEqual(
    entries.map(({ kind }) => kind),
    ["user-message", "assistant-message", "acknowledged-turn", "user-message", "assistant-message"],
  );
  assert.equal(entries[2].turnId, "turn-2");
});

test("a change to A reuses B's displayed rows without grouping A around them", () => {
  const timeline = new ConversationTimeline();
  const task = idleTask();
  const events = ["a", "b", "b", "a"].map((turnId, index) => ({
    id: String(index),
    taskId: task.taskId,
    position: { anchorMs: index, index: 0 },
    type: index < 2 ? "user_message" : "assistant_message",
    payload: { turnId, itemId: String(index), text: "text", phase: "final" },
  }));
  const before = timeline.read(events, task, false);
  const next = [
    ...events.slice(0, 3),
    { ...events[3], payload: { ...events[3].payload, text: "updated" } },
  ];
  const after = timeline.read(next, task, false);
  assert.deepEqual(
    after.entries.map((e) => e.eventId),
    ["0", "1", "2", "3"],
  );
  assert.equal(after.entries[1], before.entries[1]);
  assert.equal(after.entries[2], before.entries[2]);
  assert.equal(after.entries[3].event.payload.text, "updated");
  assert.deepEqual(after, new ConversationTimeline().read(next, task, false));
  assert.equal(timeline.read(next, task, false), after);
});

test("an independent approval resolution invalidates the turn that requested it", () => {
  const timeline = new ConversationTimeline();
  const task = idleTask();
  const a = turnEvent("ask", "approval_requested", 1, { approvalId: "q" });
  const b = turnEvent("end", "turn_completed", 2, { status: "completed" });
  const resolution = {
    ...a,
    id: "yes",
    type: "approval_resolved",
    scope: "identity",
    position: { anchorMs: 3, index: 0 },
    payload: { approvalId: "q" },
  };
  assert.ok(timeline.read([a, b], task, false).entries.some((e) => e.kind === "approvals"));
  assert.ok(!timeline.read([a, b, resolution], task, false).entries.some((e) => e.kind === "approvals"));
});

test("reuse depends on message links, file root and the visible standalone events", () => {
  const model = new ConversationTimeline();
  const task = { taskId: "thread-1", cwdPath: "src" };
  const status = { id: "status", type: "prompt_sent", payload: { text: "later" } };
  const prompt = {
    ...messageEvent("user_message"),
    id: "prompt",
    taskId: task.taskId,
    payload: { text: "now" },
  };
  const first = model.read([status, prompt], task, false).entries;
  const fileLinks = [{ target: "readme", href: "/tasks/a" }];
  const changed = { ...prompt, fileLinks };
  const linked = model.read([status, changed], task, false).entries;
  assert.equal(linked[0], first[0]);
  assert.equal(linked[1].fileLinks, fileLinks);
  const moved = model.read([status, changed], { ...task, cwdPath: "src/new" }, false).entries;
  assert.notEqual(moved[1], linked[1]);
  assert.equal(
    model.read([status, { ...prompt, payload: { text: "later" } }], task, false).entries.length,
    1,
  );
});

test("losing live status and resuming with the same events reconsiders the active turn", () => {
  const timeline = new ConversationTimeline();
  const task = activeTask();
  const events = [commandEvent("a", 1, "completed"), commandEvent("b", 2, "inProgress")];
  const live = timeline.read(events, task, false);
  assert.equal(live.activeTurn.turnId, "turn-1");
  assert.deepEqual(
    live.entries.map((row) => row.kind),
    ["run-group"],
  );

  const stale = timeline.read(events, task, true);
  assert.equal(stale.activeTurn, null);
  assert.deepEqual(
    stale.entries.map((row) => row.kind),
    ["command", "command"],
  );
  assert.deepEqual(timeline.read(events, task, false), live);
});

const HEADER = '```caffold\ntype = "task-prompt"\n```';

const TASK_PROMPT = {
  type: "task-prompt",
  fromTaskId: "T2",
  requestId: "R2",
  header: HEADER,
};

const TASK_TURN_EVENT = {
  type: "task-turn-event",
  taskId: "T2",
  title: "Bot board",
  taskPath: "/tasks/T2",
  kind: "completed",
  header: HEADER,
};

const SCHEDULE_PROMPT = {
  type: "schedule-prompt",
  scheduleId: "S1",
  name: "Nightly release",
  scheduledAt: "2026-12-17T21:00:00+09:00",
  attemptedAt: "2026-12-17T21:00:01+09:00",
  timeZone: "Asia/Seoul",
  header: HEADER,
};

function idleTask() {
  return {
    id: "thread-1",
    taskId: "thread-1",
    threadStatus: { type: "idle" },
  };
}

function emptyThinking(itemId, anchorMs) {
  return turnEvent(itemId, "reasoning", anchorMs, {
    itemId,
    summary: [],
    content: [""],
  });
}

function approval(targetItemId, at) {
  return {
    ...turnEvent(`answer-${at}`, "approval_resolved", at, {
      approvalId: `a-${at}`,
      targetItemId,
      outcome: "allow",
      reviewed: { provider: "OpenAI", allows: true, concern: 0.02 },
    }),
    observedMs: at,
  };
}

function commandEvent(itemId, anchorMs, status) {
  return {
    ...turnEvent(itemId, "command_execution", anchorMs, {
      itemId,
      command: `check ${itemId}`,
      status,
    }),
    taskId: "thread-1",
  };
}

function toolCallEvent(itemId, anchorMs, status) {
  return {
    ...turnEvent(itemId, "tool_call", anchorMs, {
      itemId,
      name: `read_note_${itemId}`,
      status,
    }),
    taskId: "thread-1",
  };
}

function activeTask() {
  return {
    id: "thread-1",
    taskId: "thread-1",
    threadStatus: { type: "active", activeFlags: [] },
    activeTurn: { id: "turn-1", startedAtMs: 1 },
  };
}

function turnEvent(id, type, anchorMs, payload) {
  return {
    id,
    taskId: "thread-1",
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
