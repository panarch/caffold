import type { TaskDetail, TaskEvent, TaskFileLink } from "#app/api.js";
import type { TaskEventMessage } from "#app/pages/(task-workspace)/conversation-session.js";
import { taskDetailId } from "#app/pages/(task-workspace)/task-identity.js";
import { ConversationProjection } from "./conversation/projection.js";
import { sameDetailValue } from "./detail-value.js";

export {
  comparePositions,
  projectionRevision,
} from "./conversation/projection.js";

interface RetainedConversation {
  events: TaskEvent[];
  projection: ConversationProjection;
}

type FileHref = (taskId: string, link: TaskFileLink) => string | null;

// Each Task has one list for its server records and local prompt overlays.
export class TaskConversations {
  private readonly byThread = new Map<string, RetainedConversation>();

  constructor(private readonly fileHref: FileHref) {}

  events(taskId: string) {
    return this.byThread.get(taskId)?.events ?? [];
  }

  setEvents(taskId: string, events: TaskEvent[]) {
    retainEvents(this.forTask(taskId), events);
  }

  resetRevision(taskId: string) {
    this.byThread.get(taskId)?.projection.reset();
  }

  applySnapshot(detail: TaskDetail) {
    const conversation = this.forTask(taskDetailId(detail));
    const events = conversation.projection.snapshot(conversation.events, {
      ...detail,
      events: withDetailFileLinks(
        detail.events ?? [],
        detail.fileLinks,
        this.fileHref,
      ),
    });
    return events && retainEvents(conversation, events);
  }

  applyEvent(message: TaskEventMessage) {
    const { taskId, event, fileLinks, eventRevision } = message;
    if (!event || event.taskId !== taskId) return null;
    const entry = withEventFileLinks(event, fileLinks, this.fileHref);
    const conversation = this.forTask(taskId);
    const events = conversation.projection.delta(
      conversation.events,
      entry,
      eventRevision,
    );
    if (!events) return null;
    retainEvents(conversation, events);
    return entry;
  }

  private forTask(taskId: string) {
    let conversation = this.byThread.get(taskId);
    if (!conversation) {
      conversation = { events: [], projection: new ConversationProjection() };
      this.byThread.set(taskId, conversation);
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
  fileHref: FileHref,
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
    withEventFileLinks(event, linksByEvent.get(`${event?.id ?? ""}`), fileHref),
  );
}

function withEventFileLinks(
  event: TaskEvent,
  fileLinks: TaskFileLink[] | undefined,
  fileHref: FileHref,
) {
  const links = [];
  for (const link of Array.isArray(fileLinks) ? fileLinks : []) {
    if (link?.eventId !== event.id || !link.target || !link.taskRelativePath)
      continue;
    const href = fileHref(event.taskId, link);
    if (href) links.push({ target: link.target, href });
  }
  return links.length ? { ...event, fileLinks: links } : event;
}
