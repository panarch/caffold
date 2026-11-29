import type { TaskDetail, TaskEvent, TaskFileLink } from "#app/api.js";
import { taskDetailThreadId } from "#tasks/task-list-model.js";
import type { TaskEventMessage } from "../session.js";
import { ConversationProjection } from "./conversation/projection.js";

export {
  comparePositions,
  projectionRevision,
} from "./conversation/projection.js";

interface RetainedConversation {
  events: TaskEvent[];
  projection: ConversationProjection;
}

// Each Task has one list for its server records and local prompt overlays.
export class TaskConversations {
  private readonly byThread = new Map<string, RetainedConversation>();

  events(threadId: string) {
    return this.byThread.get(threadId)?.events ?? [];
  }

  setEvents(threadId: string, events: TaskEvent[]) {
    retainEvents(this.forTask(threadId), events);
  }

  resetRevision(threadId: string) {
    this.byThread.get(threadId)?.projection.reset();
  }

  applySnapshot(detail: TaskDetail) {
    const conversation = this.forTask(taskDetailThreadId(detail));
    const events = conversation.projection.snapshot(conversation.events, {
      ...detail,
      events: withDetailFileLinks(detail.events ?? [], detail.fileLinks),
    });
    return events && retainEvents(conversation, events);
  }

  applyEvent(message: TaskEventMessage) {
    const { threadId, event, fileLinks, eventRevision } = message;
    if (!event || event.threadId !== threadId) return null;
    const entry = withEventFileLinks(event, fileLinks);
    const conversation = this.forTask(threadId);
    const events = conversation.projection.delta(
      conversation.events,
      entry,
      eventRevision,
    );
    if (!events) return null;
    retainEvents(conversation, events);
    return entry;
  }

  private forTask(threadId: string) {
    let conversation = this.byThread.get(threadId);
    if (!conversation) {
      conversation = { events: [], projection: new ConversationProjection() };
      this.byThread.set(threadId, conversation);
    }
    return conversation;
  }
}

function retainEvents(conversation: RetainedConversation, events: TaskEvent[]) {
  if (!sameDetailValue(conversation.events, events)) {
    conversation.events = [...events];
  }
  return conversation.events;
}

function withDetailFileLinks(
  events: TaskEvent[],
  fileLinks: TaskFileLink[] | undefined,
) {
  const linksByEvent = new Map<string, TaskFileLink[]>();
  for (const link of Array.isArray(fileLinks) ? fileLinks : []) {
    const eventId = `${link?.eventId ?? ""}`.trim();
    if (!eventId) {
      continue;
    }
    const links = linksByEvent.get(eventId) ?? [];
    links.push(link);
    linksByEvent.set(eventId, links);
  }
  return events.map((event) =>
    withEventFileLinks(event, linksByEvent.get(`${event?.id ?? ""}`)),
  );
}

function withEventFileLinks(
  event: TaskEvent,
  fileLinks: TaskFileLink[] | undefined,
) {
  const links = (Array.isArray(fileLinks) ? fileLinks : []).filter(
    (link) =>
      `${link?.eventId ?? ""}` === `${event.id ?? ""}` &&
      `${link?.target ?? ""}` &&
      `${link?.taskRelativePath ?? ""}`,
  );
  return links.length ? { ...event, fileLinks: links } : event;
}

// Equivalent Task metadata and event records arrive as fresh JSON on each sync.
export function sameDetailValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object"
  ) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameDetailValue(value, right[index]))
    );
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  const rightKeys = Object.keys(rightRecord);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(rightRecord, key) &&
        sameDetailValue(leftRecord[key], rightRecord[key]),
    )
  );
}
