import type { Task, TaskEvent } from "#app/api.js";
import { displayLocale } from "#app/localization.js";
import { isTaskActivelyWorking } from "#app/pages/(task-workspace)/runtime-state.js";
import {
  type ConversationGroup,
  conversationGroups,
  pendingApprovals,
  type TurnGroup,
  taskEventAnchorMs,
} from "#app/pages/(task-workspace)/task-events.js";
import {
  displayTimeZone,
  effectiveTaskFileRoot,
} from "#app/pages/(task-workspace)/task-format.js";
import {
  type ActiveTurnPresentation,
  activeTurnPresentation,
} from "./active-turn.js";
import type { ConversationEntry } from "./entries.js";
import {
  approvalsEntry,
  conversationEventEntry,
} from "./timeline/event-rows.js";
import { type TurnOptions, turnGroupEntries } from "./timeline/turn-rows.js";

export interface ActiveTurnStatus extends ActiveTurnPresentation {
  identity: string;
  turnId: string;
}

interface TimelineResult {
  entries: ConversationEntry[];
  activeTurn: ActiveTurnStatus | null;
}

interface CachedTurn {
  id: string;
  events: TaskEvent[];
  active: boolean;
  approvals?: Set<string>;
  rows: ReturnType<typeof turnGroupEntries>;
}

// One view of the ordered events accepted by TaskConversations. Reuse a
// turn's rows, never its placement: another turn can occur between its
// prompt and its answer.
export class ConversationTimeline {
  private turns = new WeakMap<TaskEvent, CachedTurn>();
  private standalone = new WeakMap<TaskEvent, ConversationEntry>();
  private previous?: {
    events: TaskEvent[];
    task: Task;
    disabled: boolean;
    result: TimelineResult;
  };
  private context = "";

  read(events: TaskEvent[], task: Task, disabled: boolean): TimelineResult {
    const previous = this.previous;
    const fileRoot = effectiveTaskFileRoot(task);
    const context = JSON.stringify([
      task.taskId,
      fileRoot,
      displayLocale(),
      displayTimeZone(),
    ]);
    if (context !== this.context) {
      this.context = context;
      this.turns = new WeakMap();
      this.standalone = new WeakMap();
    } else if (
      previous?.task === task &&
      previous.disabled === disabled &&
      previous.events === events
    ) {
      return previous.result;
    }

    const result = this.placeEntries(events, task, disabled, fileRoot);
    this.previous = { events, task, disabled, result };
    return result;
  }

  private placeEntries(
    events: TaskEvent[],
    task: Task,
    disabled: boolean,
    filePathPresentationBase: string,
  ): TimelineResult {
    const groups = conversationGroups(events);
    const working = !disabled && isTaskActivelyWorking(task);
    const activeGroupIndex = working ? activeTurnGroupIndex(groups, task) : -1;
    const pendingApprovalIds = new Set(
      pendingApprovals(events).flatMap(
        (event) => event.payload?.approvalId || [],
      ),
    );
    const userPrompts = new Set(
      events
        .filter((event) => event.type === "user_message")
        .map((event) =>
          `${event.payload?.text ?? event.payload?.prompt ?? ""}`.trim(),
        )
        .filter(Boolean),
    );

    const eventOrder = new Map(events.map((event, index) => [event, index]));
    const placed: { entry: ConversationEntry; order: number }[] = [];
    for (const [index, group] of groups.entries()) {
      if (group.kind === "turn") {
        const active =
          working &&
          (index === activeGroupIndex || task.activeTurn?.id === group.turnId);
        const rows = this.rowsForTurn(group, {
          taskId: task.taskId,
          active,
          pendingApprovalIds,
          filePathPresentationBase,
        });
        for (const [sources, entry] of rows) {
          if (entry)
            placed.push({ entry, order: earliestOrder(sources, eventOrder) });
        }
        continue;
      }

      const event = group.event;
      const order = eventOrder.get(event) ?? Number.MAX_SAFE_INTEGER;
      if (
        event.type === "approval_requested" &&
        pendingApprovalIds.has(event.payload?.approvalId ?? "")
      ) {
        placed.push({ entry: approvalsEntry([event]), order });
      } else if (shouldShowStandaloneEvent(event, userPrompts)) {
        let entry = this.standalone.get(event);
        if (!entry) {
          entry = conversationEventEntry(event, {
            active: false,
            filePathPresentationBase,
          });
          this.standalone.set(event, entry);
        }
        placed.push({ entry, order });
      }
    }

    // A stable sort keeps a summary before the answer when both use the
    // answer's position.
    const entries = placed
      .sort((a, b) => a.order - b.order)
      .map(({ entry }) => entry);
    if (!working) return { entries, activeTurn: null };

    const group = groups[activeGroupIndex];
    const turn = group?.kind === "turn" ? group : null;
    const turnId = turn?.turnId ?? task.activeTurn?.id ?? "active-turn";
    return {
      entries,
      activeTurn: {
        identity: `active-turn:${task.taskId ?? ""}:${turnId}`,
        turnId,
        ...activeTurnPresentation(turn?.events, task),
      },
    };
  }

  private rowsForTurn(group: TurnGroup, options: TurnOptions) {
    const { active, pendingApprovalIds } = options;
    const first = group.events[0];
    const previous = this.turns.get(first);
    if (
      previous &&
      previous.id === group.turnId &&
      previous.active === active &&
      sameTurn(previous, group.events, pendingApprovalIds)
    )
      return previous.rows;

    const rows = turnGroupEntries(group, options);
    this.turns.set(first, {
      id: group.turnId,
      events: group.events,
      active,
      approvals: pendingApprovalIds.size
        ? new Set(
            group.events.flatMap((event) => {
              const id = event.payload?.approvalId;
              return id && pendingApprovalIds.has(id) ? [id] : [];
            }),
          )
        : undefined,
      rows,
    });
    return rows;
  }
}

function activeTurnGroupIndex(groups: ConversationGroup[], task: Task) {
  const exactIndex = groups.findIndex(
    (group) => group.kind === "turn" && group.turnId === task.activeTurn?.id,
  );
  if (exactIndex >= 0) {
    return exactIndex;
  }

  const startedMs = Number(task.activeTurn?.startedAtMs);
  if (!Number.isFinite(startedMs) || startedMs <= 0) {
    return -1;
  }
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index];
    if (group.kind !== "turn") {
      continue;
    }
    const hasCurrentEvent = group.events.some((event) => {
      const anchorMs = taskEventAnchorMs(event);
      return anchorMs !== null && anchorMs >= startedMs - 2_000;
    });
    if (hasCurrentEvent) {
      return index;
    }
  }
  return groups.findLastIndex((group) => group.kind === "turn");
}

function shouldShowStandaloneEvent(event: TaskEvent, userPrompts: Set<string>) {
  if (event.type === "prompt_sent") {
    const prompt = `${
      event.payload?.prompt ?? event.payload?.text ?? ""
    }`.trim();
    return Boolean(prompt && !userPrompts.has(prompt));
  }
  return ![
    "thread_started",
    "turn_started",
    "turn_completed",
    "thread_status_changed",
    "approval_requested",
    "approval_resolved",
    "diff_updated",
    "tool_call",
    "other_work",
    "context_compaction",
    "wait",
  ].includes(event.type);
}

function earliestOrder(
  events: TaskEvent[],
  eventOrder: Map<TaskEvent, number>,
) {
  return events.reduce(
    (earliest, event) => Math.min(earliest, eventOrder.get(event) ?? earliest),
    Number.MAX_SAFE_INTEGER,
  );
}

function sameTurn(
  previous: CachedTurn,
  events: TaskEvent[],
  pending: Set<string>,
) {
  return (
    previous.events.length === events.length &&
    events.every((event, index) => {
      if (event !== previous.events[index]) return false;
      if (event.type !== "approval_requested") return true;
      const id = event.payload?.approvalId ?? "";
      return Boolean(previous.approvals?.has(id)) === pending.has(id);
    })
  );
}
