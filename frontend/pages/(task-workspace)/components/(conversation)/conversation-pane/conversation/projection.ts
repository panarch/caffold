import type { TaskDetail, TaskEvent, TaskEventsRange } from "#app/api.js";
import {
  applyDetailRange,
  applyProjectionDelta,
  comparePositions,
  eventIdentityKey,
  historyPosition,
  positionWithinRange,
} from "#app/pages/(task-workspace)/task-events.js";

interface RevisedRange extends TaskEventsRange {
  revision: number;
}

// Publication revisions apply only to the identities or membership extents
// the server supplied. Extents also remember deletions, so an unseen stale
// delta cannot resurrect an item removed by a newer snapshot.
export class ConversationProjection {
  private items = new Map<string, number>();
  private ranges: RevisedRange[] = [];
  private resetRevision = 0;
  private epoch: string | null = null;

  reset() {
    this.items = new Map();
    this.ranges = [];
    this.resetRevision = 0;
  }

  snapshot(current: TaskEvent[], detail: TaskDetail) {
    const revision = projectionRevision(detail?.eventRevision);
    if (revision === null) return null;
    const reset = projectionRevision(detail.eventResetRevision) ?? 0;
    if (detail.eventEpoch && detail.eventEpoch !== this.epoch) {
      if (reset < this.resetRevision) return null;
      current = current.filter(
        (event) =>
          event.payload?.optimistic ||
          (this.revision(event) > reset && this.epoch !== null && reset > 0),
      );
      this.epoch = detail.eventEpoch;
    }
    if (reset > this.resetRevision) {
      current = current.filter(
        (event) => event.payload?.optimistic || this.revision(event) > reset,
      );
      this.resetRevision = reset;
    }

    const range = detail.eventsRange ?? null;
    const existing = new Map(
      current.map((event) => [eventIdentityKey(event), event]),
    );
    const accepted: TaskEvent[] = [];
    for (const event of detail.events ?? []) {
      const previous = existing.get(eventIdentityKey(event));
      // Repeated prompt/start boundaries outside an extent cannot replace a
      // retained item outside that extent (including its stable position).
      if (
        previous &&
        !previous.payload?.optimistic &&
        range &&
        event.scope !== "identity" &&
        !positionWithinRange(historyPosition(previous), range)
      )
        continue;
      if (revision >= Math.max(this.revision(event), this.revision(previous))) {
        accepted.push(
          previous?.promptRowId
            ? { ...event, promptRowId: previous.promptRowId }
            : event,
        );
      }
    }

    const retained = current.filter(
      (event) =>
        event.payload?.optimistic ||
        !range ||
        !positionWithinRange(historyPosition(event), range) ||
        revision < this.revision(event),
    );

    for (const event of accepted)
      this.items.set(eventIdentityKey(event), revision);
    if (range) {
      this.ranges = this.ranges.filter(
        (previous) =>
          previous.revision > revision || !containsRange(range, previous),
      );
      this.ranges.push({ ...range, revision });
    }

    return applyDetailRange(retained, accepted, null);
  }

  delta(current: TaskEvent[], event: TaskEvent, value: unknown) {
    const revision = projectionRevision(value);
    if (revision === null || !eventIdentityKey(event)) return null;
    const previous = current.find(
      (candidate) => eventIdentityKey(candidate) === eventIdentityKey(event),
    );
    if (revision <= Math.max(this.revision(event), this.revision(previous)))
      return null;
    this.items.set(eventIdentityKey(event), revision);
    return applyProjectionDelta(current, event);
  }

  private revision(event: TaskEvent | undefined) {
    // A local prompt has no publication revision or server-owned position.
    if (!event || event.payload?.optimistic) return -1;
    // Conversation replacement invalidates every identity, even outside history.
    const ownRevision = Math.max(
      this.items.get(eventIdentityKey(event)) ?? -1,
      this.resetRevision || -1,
    );
    const position = historyPosition(event);
    if (!position) return ownRevision;
    return this.ranges.reduce(
      (revision, range) =>
        positionWithinRange(position, range)
          ? Math.max(revision, range.revision)
          : revision,
      ownRevision,
    );
  }
}

export function projectionRevision(value: unknown) {
  return Number.isSafeInteger(value) && (value as number) >= 0
    ? (value as number)
    : null;
}

function containsRange(outer: TaskEventsRange, inner: TaskEventsRange) {
  return (
    (!outer.from ||
      (inner.from && comparePositions(outer.from, inner.from) <= 0)) &&
    (!outer.to || (inner.to && comparePositions(outer.to, inner.to) >= 0))
  );
}
