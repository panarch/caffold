import type { TaskEvent, TaskEventPayload } from "#app/api.js";
import { message as translate } from "#app/localization.js";
import {
  type AssistantMessagePhase,
  assistantMessagePhase,
  eventIdentityKey,
  fileChangePathPresentations,
  taskEventAnchorMs,
  taskEventPositionIndex,
} from "#app/pages/(task-workspace)/task-events.js";
import {
  formatStatus,
  otherWorkPresentation,
} from "#app/pages/(task-workspace)/task-format.js";
import type { MessageAttachment } from "../components/message-attachments.js";
import {
  type ApprovalsEntry,
  type ConversationEntry,
  eventFields,
  type FileChangeEntry,
  statusEntry,
  userMessageEntry,
} from "../entries.js";
import { copy } from "./event-rows.locale.js";

interface EntryOptions {
  active: boolean;
  messagePhase?: AssistantMessagePhase;
  turnCompletedMs?: number | null;
  filePathPresentationBase: string;
}

// The entry one event draws on its own, outside a finished turn's work.
export function conversationEventEntry(
  event: TaskEvent,
  options: EntryOptions,
): ConversationEntry {
  const payload = event.payload ?? {};
  if (event.type === "user_message") {
    return userMessageEntry(event);
  }
  if (event.type === "assistant_message") {
    return assistantMessageEntry(event, options);
  }
  if (event.type === "generated_image") {
    return generatedImageEntry(event);
  }
  if (event.type === "reasoning") {
    return thinkingEntry(event, reasoningText(payload), options.active);
  }
  if (event.type === "plan") {
    return toolEntry(event, translate(copy.plan), payload.text);
  }
  if (event.type === "command_execution") {
    return { ...eventFields(event), kind: "command", event };
  }
  if (event.type === "file_change") {
    return fileChangeEntry(event, options.filePathPresentationBase);
  }
  if (event.type === "tool_call") {
    return { ...eventFields(event), kind: "tool-call", event };
  }
  if (event.type === "other_work") {
    const work = otherWorkPresentation(payload);
    return toolEntry(event, work.label, work.text, work.tone);
  }
  if (event.type === "agent_failure") {
    return toolEntry(event, translate(copy.error), payload.text, "danger");
  }
  if (event.type === "task_failed") {
    return toolEntry(event, translate(copy.error), event.summary, "danger");
  }
  return statusEntry(event);
}

export function approvalsEntry(approvals: TaskEvent[]): ApprovalsEntry {
  const identity = `approvals:${JSON.stringify(
    approvals.map((approval) => approval.payload?.approvalId),
  )}`;
  return {
    kind: "approvals",
    identity,
    requests: approvals.map((approval) => approval.payload ?? {}),
  };
}

// A picture the agent made, shown by the same list as a prompt's pictures.
function generatedImageEntry(event: TaskEvent): ConversationEntry {
  if (!event.payload?.available) {
    return statusEntry(event);
  }
  return {
    ...eventFields(event),
    kind: "generated-image",
    attachments: [generatedImagePresentation(event)],
  };
}

// What the agent said, in whichever list the conversation is placing it.
// An inline message and the same message folded into a finished turn's work
// details are one component in two positions, so the card itself is owned by
// `caffold-assistant-message` rather than drawn here twice.
function assistantMessageEntry(
  event: TaskEvent,
  { messagePhase, turnCompletedMs = null }: EntryOptions,
): ConversationEntry {
  const suggestedPrompts = event.payload?.suggestedPrompts;
  if (
    !`${event.payload?.text ?? ""}`.trim() &&
    !(Array.isArray(suggestedPrompts) && suggestedPrompts.length)
  ) {
    return statusEntry(event);
  }
  return {
    ...eventFields(event),
    kind: "assistant-message",
    event,
    phase: messagePhase ?? assistantMessagePhase(event.payload?.phase),
    turnCompletedMs,
  };
}

function thinkingEntry(
  event: TaskEvent,
  text: string,
  active: boolean,
): ConversationEntry {
  const value = text.trim();
  if (!value) {
    return statusEntry(event);
  }
  const identity = eventIdentityKey(event);
  return {
    ...eventFields(event),
    kind: "thinking",
    state: active ? "active" : "complete",
    disclosureKey: identity ? `thinking:${identity}` : "",
    text: value,
    taskId: event.taskId,
    fileLinks: event.fileLinks ?? [],
  };
}

function toolEntry(
  event: TaskEvent,
  label: string,
  text: string | undefined,
  tone: "danger" | "neutral" = "neutral",
): ConversationEntry {
  const value = `${text ?? ""}`.trim();
  if (!value) {
    return statusEntry(event);
  }
  return { ...eventFields(event), kind: "tool", label, text: value, tone };
}

function fileChangeEntry(
  event: TaskEvent,
  filePathPresentationBase: string,
): FileChangeEntry {
  const payload = event.payload ?? {};
  const count = Array.isArray(payload.paths) ? payload.paths.length : 0;
  const status = payload.status
    ? translate(copy.statusLabel, { status: formatStatus(payload.status) })
    : "";
  const summary =
    count === 1
      ? translate(copy.count1ChangedFile)
      : translate(copy.countChangedFiles, { count });
  const identity =
    eventIdentityKey(event) ||
    [
      "file-change",
      event.taskId,
      taskEventAnchorMs(event),
      taskEventPositionIndex(event),
    ].join(":");
  return {
    ...eventFields(event),
    identity,
    kind: "file-change",
    summary: status ? `${summary} · ${status}` : summary,
    files: fileChangePathPresentations([event], filePathPresentationBase),
  };
}

function reasoningText(payload: TaskEventPayload) {
  const summary = Array.isArray(payload.summary)
    ? payload.summary.filter(Boolean).join("\n\n")
    : "";
  const content = Array.isArray(payload.content)
    ? payload.content.filter(Boolean).join("\n\n")
    : "";
  return [summary, content].filter(Boolean).join("\n\n");
}

function generatedImagePresentation(event: TaskEvent): MessageAttachment {
  const payload = event.payload ?? {};
  const { taskId } = event;
  const itemId = `${payload.itemId ?? ""}`.trim();
  const src =
    taskId && itemId
      ? `/api/tasks/${encodeURIComponent(taskId)}/generated-images/${encodeURIComponent(itemId)}`
      : "";
  return {
    src,
    name: `${payload.name ?? translate(copy.generatedImageName)}`.trim(),
  };
}
