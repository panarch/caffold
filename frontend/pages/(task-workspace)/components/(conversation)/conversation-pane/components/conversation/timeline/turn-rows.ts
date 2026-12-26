import type { TaskEvent } from "#app/api.js";
import { message as translate } from "#app/localization.js";
import {
  assistantMessagePhase,
  eventIdentityKey,
  isFinalAssistantEvent,
  isTerminalTurnEvent,
  isWorkEvent,
  type TurnGroup,
  taskEventAnchorMs,
} from "#app/pages/(task-workspace)/task-events.js";
import {
  formatDuration,
  taskEventObservedMs,
} from "#app/pages/(task-workspace)/task-format.js";
import {
  type ConversationEntry,
  type RunGroupEntry,
  type StatusEntry,
  type TurnWorkEntry,
  type UserMessageEntry,
  userMessageEntry,
} from "../entries.js";
import { groupRuns, type RunKind, runGroupIdentity } from "../runs.js";
import { approvalsEntry, conversationEventEntry } from "./event-rows.js";
import { copy } from "./turn-rows.locale.js";

export interface TurnOptions {
  taskId: string;
  active: boolean;
  pendingApprovalIds: Set<string>;
  filePathPresentationBase: string;
}

// A turn's entries, each with the events it stands for: a finished turn shows
// its prompt, its work folded into one entry, and its answer; a turn still
// running shows each piece of work as it comes.
export function turnGroupEntries(
  group: TurnGroup,
  options: TurnOptions,
): Array<[TaskEvent[], ConversationEntry | null]> {
  const assistantEvents = group.events.filter(
    (event) => event.type === "assistant_message",
  );
  const terminalEvent = group.events.find(isTerminalTurnEvent);
  const finalAssistantEvent =
    assistantEvents.findLast(isFinalAssistantEvent) ?? assistantEvents.at(-1);

  const isComplete =
    Boolean(terminalEvent) ||
    (Boolean(
      finalAssistantEvent && isFinalAssistantEvent(finalAssistantEvent),
    ) &&
      !options.active);

  if (isComplete) {
    return completedTurnEntries(
      group,
      options,
      terminalEvent,
      finalAssistantEvent,
    );
  }

  return groupRuns(group.events, {
    includeInProgress: options.active,
    isShown: (event) => isShownWhileTurnRuns(event, options.pendingApprovalIds),
  }).map((segment) =>
    segment.group
      ? [segment.group, runGroupEntry(segment.kind, segment.group)]
      : [[segment.event], runningTurnEntry(segment.event, options)],
  );
}

function completedTurnEntries(
  group: TurnGroup,
  { taskId, pendingApprovalIds, filePathPresentationBase }: TurnOptions,
  terminalEvent: TaskEvent | undefined,
  finalAssistantEvent: TaskEvent | undefined,
): Array<[TaskEvent[], ConversationEntry | null]> {
  const output: Array<[TaskEvent[], ConversationEntry]> = [];
  // A background task opens its own turn. Every user message in it is steering.
  const openingPrompt = group.events.some(
    (event) =>
      (event.type === "turn_started" || event === terminalEvent) &&
      event.payload?.origin?.type === "backgroundTask",
  )
    ? undefined
    : group.events.find((event) => event.type === "user_message");
  const workEvents = group.events.filter(
    (event) =>
      isWorkEvent(event) ||
      (event.type === "user_message" && event !== openingPrompt) ||
      (event.type === "assistant_message" && event !== finalAssistantEvent),
  );
  const approvals = group.events.filter(
    (event) =>
      event.type === "approval_requested" &&
      pendingApprovalIds.has(event.payload?.approvalId ?? ""),
  );

  const entryOf = (event: TaskEvent): [TaskEvent[], ConversationEntry] => [
    [event],
    conversationEventEntry(event, {
      active: false,
      filePathPresentationBase,
    }),
  ];

  const promptEntry = openingPrompt ? userMessageEntry(openingPrompt) : null;
  if (openingPrompt && promptEntry) {
    output.push([[openingPrompt], promptEntry]);
  }
  const lastWork = workEvents.at(-1);
  if (lastWork) {
    output.push([
      // A resolved control can arrive after the answer. The completed work
      // summary still belongs before that answer, without rewriting events.
      finalAssistantEvent ? [lastWork, finalAssistantEvent] : [lastWork],
      turnWorkEntry(
        group,
        workEvents,
        terminalEvent,
        taskId,
        filePathPresentationBase,
      ),
    ]);
  }
  output.push(
    ...group.events
      .filter((event) => event.type === "generated_image")
      .map(entryOf),
  );
  // A failure stands on its own beside the messages: it is why nothing
  // happened, and must not need work details expanded to be seen.
  output.push(
    ...group.events
      .filter((event) => event.type === "agent_failure")
      .map(entryOf),
  );
  if (approvals.length > 0) {
    output.push([approvals, approvalsEntry(approvals)]);
  }
  if (finalAssistantEvent) {
    output.push([
      [finalAssistantEvent],
      conversationEventEntry(finalAssistantEvent, {
        active: false,
        messagePhase: "final",
        turnCompletedMs: taskEventObservedMs(terminalEvent),
        filePathPresentationBase,
      }),
    ]);
  }

  const prompt = acknowledgedPrompt(
    group,
    promptEntry,
    terminalEvent,
    finalAssistantEvent,
    approvals,
  );
  if (!prompt) {
    return output;
  }
  return [
    [
      group.events,
      {
        kind: "acknowledged-turn",
        identity: `${prompt.taskId}:acknowledged-turn:${turnGroupDisclosureIdentity(group)}`,
        turnId: group.turnId,
        prompt,
        entries: output.map(([, entry]) => entry),
      },
    ],
  ];
}

// The prompt a finished turn did nothing but acknowledge, or null when the
// turn cannot be read that way: Caffold or another agent sent its only prompt,
// the turn completed, the agent wrote exactly [ACK] as its answer, and the turn
// holds no pending approval, picture or failure. A failed Task's event, a
// worktree follow-up and a browser input result carry a failure or a person's
// own request, so their turns stay unfolded.
function acknowledgedPrompt(
  group: TurnGroup,
  prompt: UserMessageEntry | StatusEntry | null,
  terminalEvent: TaskEvent | undefined,
  finalAssistantEvent: TaskEvent | undefined,
  pendingApprovals: TaskEvent[],
) {
  if (prompt?.kind !== "user-message" || !prompt.sentByAgent) {
    return null;
  }

  const sender = prompt.sentByAgent;
  const sentWithoutPerson =
    sender.type === "task-prompt" ||
    sender.type === "voice-call" ||
    sender.type === "schedule-prompt" ||
    (sender.type === "task-turn-event" && sender.kind === "completed");
  const onlyPrompt =
    group.events.filter((event) => event.type === "user_message").length === 1;
  const completed =
    terminalEvent?.type === "turn_completed" &&
    terminalEvent.payload?.status === "completed";
  const answer = finalAssistantEvent?.payload ?? {};
  const acknowledgement =
    `${answer.text ?? ""}`.trim() === "[ACK]" &&
    assistantMessagePhase(answer.phase) !== "progress" &&
    !answer.suggestedPrompts?.length;
  const shownApart =
    pendingApprovals.length > 0 ||
    group.events.some((event) =>
      ["generated_image", "agent_failure", "task_failed"].includes(event.type),
    );

  return sentWithoutPerson &&
    onlyPrompt &&
    completed &&
    acknowledgement &&
    !shownApart
    ? { ...prompt, sentByAgent: sender }
    : null;
}

function runningTurnEntry(
  event: TaskEvent,
  { pendingApprovalIds, filePathPresentationBase }: TurnOptions,
) {
  if (!isShownWhileTurnRuns(event, pendingApprovalIds)) {
    return null;
  }
  if (event.type === "approval_requested") {
    return approvalsEntry([event]);
  }
  return conversationEventEntry(event, {
    active: isWorkEvent(event),
    filePathPresentationBase,
  });
}

// Whether an event of a turn not yet folded into work details is drawn as an
// entry of its own.
function isShownWhileTurnRuns(
  event: TaskEvent,
  pendingApprovalIds: Set<string>,
) {
  if (event.type === "approval_requested") {
    return pendingApprovalIds.has(event.payload?.approvalId ?? "");
  }
  return (
    event.type === "user_message" ||
    event.type === "assistant_message" ||
    event.type === "generated_image" ||
    // A failure stands beside the messages rather than folding into work
    // details: it is why nothing happened, and must not need expanding.
    event.type === "agent_failure" ||
    isWorkEvent(event)
  );
}

// The entry stands where the group's first entry stood, under that entry's
// event id, so a reader anchored on it keeps their place when the next command
// or tool call starts beside it.
function runGroupEntry(runKind: RunKind, events: TaskEvent[]): RunGroupEntry {
  return {
    kind: "run-group",
    identity: runGroupIdentity(runKind, events),
    eventId: (events[0]?.id ?? "").trim(),
    runKind,
    events,
  };
}

function turnWorkEntry(
  group: TurnGroup,
  workEvents: TaskEvent[],
  terminalEvent: TaskEvent | undefined,
  taskId: string,
  filePathPresentationBase: string,
): TurnWorkEntry {
  const duration = turnDurationLabel(group.events, terminalEvent);
  const identity = `${taskId}:turn-work:${turnGroupDisclosureIdentity(group)}`;
  return {
    kind: "turn-work",
    identity,
    turnId: group.turnId,
    label: duration
      ? translate(copy.workedForDuration, { duration })
      : translate(copy.workDetails),
    events: [...workEvents],
    filePathPresentationBase,
  };
}

function turnGroupDisclosureIdentity(group: TurnGroup) {
  // A provider's turn id comes from the payload's unchecked JSON.
  const turnId = `${group.turnId}`.trim();
  if (turnId && !turnId.startsWith("implicit-")) {
    return turnId;
  }

  const eventId = group.events.map((event) => event.id.trim()).find(Boolean);
  return eventId || eventIdentityKey(group.events[0]) || turnId;
}

function turnDurationLabel(
  events: TaskEvent[],
  terminalEvent: TaskEvent | undefined,
) {
  const started = events.find((event) => event.type === "turn_started");
  const startMs = taskEventAnchorMs(started ?? events[0]);
  const endMs = taskEventAnchorMs(terminalEvent ?? events.at(-1));
  if (startMs === null || endMs === null || endMs <= startMs) {
    return "";
  }
  return formatDuration(endMs - startMs);
}
