import type {
  ConversationFileLink,
  SentByAgent,
  TaskEvent,
  TaskEventPayload,
  TaskMessageContent,
  TaskUploadLine,
} from "#app/api.js";
import { taskImageUrl } from "#app/api.js";
import { message as translate } from "#app/localization.js";
import {
  type PromptSubmissionState,
  promptSubmissionState,
} from "#app/pages/(task-workspace)/runtime-state.js";
import {
  type AssistantMessagePhase,
  eventIdentityKey,
} from "#app/pages/(task-workspace)/task-events.js";
import {
  formatDate,
  type TaskFilePath,
  taskEventObservedMs,
} from "#app/pages/(task-workspace)/task-format.js";
import type { MessageAttachment } from "./components/message-attachments.js";
import { copy } from "./entries.locale.js";
import type { RunKind } from "./runs.js";

// A row shared by the timeline and the components that render it. Its
// identity keeps the element in place as the conversation changes.
export type ConversationEntry =
  | StatusEntry
  | UserMessageEntry
  | GeneratedImageEntry
  | AssistantMessageEntry
  | ThinkingEntry
  | ToolEntry
  | ToolCallEntry
  | CommandEntry
  | RunGroupEntry
  | FileChangeEntry
  | TurnWorkEntry
  | ApprovalsEntry
  | AcknowledgedTurnEntry;

interface EventEntry {
  identity: string;
  eventId: string;
  eventType: string;
  time: string;
}

export interface StatusEntry extends EventEntry {
  kind: "status";
  event: TaskEvent;
}

export interface UserMessageEntry extends EventEntry {
  kind: "user-message";
  text: string;
  attachments: MessageAttachment[];
  deliveryState: PromptSubmissionState | null;
  uploadLines: TaskUploadLine[];
  sentByAgent: SentByAgent | null;
  taskId: string;
  fileLinks: ConversationFileLink[];
}

interface GeneratedImageEntry extends EventEntry {
  kind: "generated-image";
  attachments: MessageAttachment[];
}

interface AssistantMessageEntry extends EventEntry {
  kind: "assistant-message";
  event: TaskEvent;
  phase: AssistantMessagePhase | null;
  turnCompletedMs: number | null;
}

export interface ThinkingEntry extends EventEntry {
  kind: "thinking";
  state: "active" | "complete";
  disclosureKey: string;
  text: string;
  taskId: string;
  fileLinks: ConversationFileLink[];
}

interface ToolEntry extends EventEntry {
  kind: "tool";
  label: string;
  text: string;
  tone: "danger" | "neutral";
}

interface ToolCallEntry extends EventEntry {
  kind: "tool-call";
  event: TaskEvent;
}

interface CommandEntry extends EventEntry {
  kind: "command";
  event: TaskEvent;
}

export interface RunGroupEntry {
  kind: "run-group";
  identity: string;
  eventId: string;
  runKind: RunKind;
  events: TaskEvent[];
}

export interface FileChangeEntry extends EventEntry {
  kind: "file-change";
  summary: string;
  files: TaskFilePath[];
}

export interface TurnWorkEntry {
  kind: "turn-work";
  identity: string;
  turnId: string;
  label: string;
  events: TaskEvent[];
  filePathPresentationBase: string;
}

export interface ApprovalsEntry {
  kind: "approvals";
  identity: string;
  requests: TaskEventPayload[];
}

// A finished turn that only acknowledged a prompt Caffold or another agent
// sent, folded into one row named by that prompt. Open, the row is followed by
// the entries the turn shows unfolded.
export interface AcknowledgedTurnEntry {
  kind: "acknowledged-turn";
  identity: string;
  turnId: string;
  prompt: UserMessageEntry & { sentByAgent: SentByAgent };
  entries: ConversationEntry[];
}

// A disclosure replaces its contents at the same reading position. If the
// event was deleted, prefer the next survivor in the old reading order.
export function replacementKey(
  previous: ConversationEntry[],
  entries: ConversationEntry[],
  key: string,
  eventId?: string,
) {
  const keys = new Set(entries.map((entry) => entry.identity));
  if (keys.has(key)) return key;
  const index = previous.findIndex((entry) => entry.identity === key);
  if (eventId) {
    const group = entries.find((entry) => containsEvent(entry, eventId));
    if (group) return group.identity;
  }
  if (index < 0) return null;
  for (let i = index + 1; i < previous.length; i++) {
    if (keys.has(previous[i].identity)) return previous[i].identity;
  }
  for (let i = index - 1; i >= 0; i--) {
    if (keys.has(previous[i].identity)) return previous[i].identity;
  }
  return null;
}

function containsEvent(entry: ConversationEntry, id: string): boolean {
  switch (entry.kind) {
    case "acknowledged-turn":
      return entry.entries.some((child) => containsEvent(child, id));
    case "run-group":
    case "turn-work":
      return entry.events.some((event) => event.id === id);
    default:
      return "eventId" in entry && entry.eventId === id;
  }
}

// A prompt, drawn by `caffold-user-message` from what it said and how far
// its delivery has got. The entry stays by identity while that changes, so an
// upload's progress and a picture's preview button survive each update.
export function userMessageEntry(
  event: TaskEvent,
): UserMessageEntry | StatusEntry {
  const message = userMessagePresentation(event.payload ?? {});
  const text = message.text.trim();
  if (!text && !message.attachments.length) {
    return statusEntry(event);
  }
  return {
    ...eventFields(event),
    kind: "user-message",
    text,
    attachments: message.attachments,
    deliveryState: promptSubmissionState(event),
    uploadLines: event.payload?.upload?.lines ?? [],
    sentByAgent: event.payload?.sentByAgent ?? null,
    taskId: event.taskId,
    fileLinks: event.fileLinks ?? [],
  };
}

// An event with nothing to show but that it happened, which
// `caffold-event-capsule` draws as one line.
export function statusEntry(event: TaskEvent): StatusEntry {
  return { ...eventFields(event), kind: "status", event };
}

export function eventFields(event: TaskEvent): EventEntry {
  const observedMs = taskEventObservedMs(event);
  return {
    identity: event.promptRowId || eventIdentityKey(event) || event.id,
    eventId: event.id.trim(),
    eventType: event.type,
    time: observedMs === null ? "" : formatDate(observedMs),
  };
}

function userMessagePresentation(payload: TaskEventPayload) {
  const content = userMessageContent(payload);
  const text = userMessageText(payload);
  const imageItems = content.filter(
    (item) => item.type === "image" || item.type === "localImage",
  );

  if (!imageItems.length) {
    return { text, attachments: [] };
  }

  const parsed = parseCodexAttachmentPrompt(text);
  const names = parsed?.fileNames ?? [];
  return {
    text: parsed?.request ?? text,
    attachments: imageItems.map((item, index) => ({
      src: taskImageSource(item),
      name:
        item.name ??
        names[index] ??
        translate(copy.attachedImageNumber, { number: index + 1 }),
    })),
  };
}

function userMessageText(payload: TaskEventPayload) {
  const prompt = `${payload.prompt ?? ""}`.trim();
  const payloadText = `${payload.text ?? ""}`.trim();
  const itemText = userMessageContent(payload)
    .filter((item) => item.type === "text" || item.type === "input_text")
    .map((item) => `${item.text ?? ""}`.trim())
    .filter(Boolean)
    .join("\n\n");
  return normalizedUserMessageText(payloadText || prompt || itemText);
}

function userMessageContent(payload: TaskEventPayload): TaskMessageContent[] {
  return Array.isArray(payload.content)
    ? payload.content.filter(
        (item): item is TaskMessageContent =>
          typeof item === "object" && item !== null,
      )
    : [];
}

function normalizedUserMessageText(text: string) {
  const isAmbientWrapper =
    text.includes("automatically supplied ambient UI state") ||
    text.includes("<in-app-browser-context") ||
    text.includes("# In app browser:");
  if (!isAmbientWrapper) {
    return text;
  }

  for (const marker of ["## My request for Codex:", "My request for Codex:"]) {
    const markerIndex = text.lastIndexOf(marker);
    if (markerIndex >= 0) {
      return text.slice(markerIndex + marker.length).trim();
    }
  }
  return text;
}

function taskImageSource(item: TaskMessageContent) {
  if (item.type === "image") {
    return safeTaskImageSource(item.url);
  }
  if (item.type !== "localImage") {
    return "";
  }
  const path = `${item.path ?? ""}`.trim();
  if (!path.startsWith("/")) {
    return "";
  }
  return taskImageUrl(path);
}

function safeTaskImageSource(value: string | undefined) {
  const source = `${value ?? ""}`.trim();
  return /^data:image\/(?:avif|gif|jpe?g|png|webp);base64,/i.test(source)
    ? source
    : "";
}

function parseCodexAttachmentPrompt(text: string) {
  const filesMarker = /^# Files mentioned by the user:\s*$/m;
  const requestMarker = /^## My request for Codex:\s*$/m;
  const filesMatch = filesMarker.exec(text);
  const requestMatch = requestMarker.exec(text);
  if (!filesMatch || !requestMatch || requestMatch.index <= filesMatch.index) {
    return null;
  }

  const fileSection = text.slice(
    filesMatch.index + filesMatch[0].length,
    requestMatch.index,
  );
  const fileNames = Array.from(
    fileSection.matchAll(/^##\s+(.+?):\s+\/.*$/gm),
    (match) => match[1].trim(),
  ).filter((name) => /\.(?:avif|gif|jpe?g|png|webp)$/i.test(name));
  const request = text
    .slice(requestMatch.index + requestMatch[0].length)
    .trim();

  return { fileNames, request };
}
