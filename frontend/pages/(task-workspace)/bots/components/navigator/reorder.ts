import {
  type ActiveBot,
  reorderBot,
  reorderWorkspace,
  type Workspace,
} from "#app/api.js";
import {
  ListReorder,
  movedBefore,
  type OrderMove,
  type OriginalOrder,
  restoredOrder,
} from "#app/pages/(task-workspace)/list-reorder.js";

export type BotMove = OrderMove<"bots" | "workspaces">;

interface ReorderHost {
  groups(): Workspace[];
  setGroups(groups: Workspace[]): void;
  refresh(): Promise<unknown>;
  showOrder(mode: BotMove["mode"], failedTitle: string | null): void;
  finished(move: BotMove, groupId: string, saved: boolean): void;
}

export class BotListReorder extends ListReorder<BotMove["mode"]> {
  constructor(private readonly host: ReorderHost) {
    super(host);
  }

  move(move: BotMove) {
    return this.request(move);
  }

  protected override save({ mode, id, beforeId }: BotMove) {
    return mode === "bots"
      ? reorderBot(id, beforeId)
      : reorderWorkspace(id, beforeId);
  }

  protected override apply(move: BotMove): OriginalOrder | null {
    const groups = this.host.groups();
    if (move.mode === "workspaces") {
      const changed = movedBefore(groups, workspaceId, move);
      if (!changed) return null;

      this.host.setGroups(changed.order);
      return {
        groupId: move.id,
        subjectTitle: changed.item.name,
        ids: changed.original,
      };
    }

    const group = groups.find((space) =>
      space.bots.some((bot) => bot.botId === move.id),
    );
    if (!group) return null;
    const changed = movedBefore(group.bots, botId, move);
    if (!changed) return null;

    this.setBots(group, changed.order);
    return {
      groupId: group.workspaceId,
      subjectTitle: changed.item.title,
      ids: changed.original,
    };
  }

  protected override restore(move: BotMove, original: OriginalOrder) {
    const groups = this.host.groups();
    if (move.mode === "workspaces") {
      this.host.setGroups(restoredOrder(groups, workspaceId, original.ids));
      return;
    }

    const group = groups.find(
      (space) => space.workspaceId === original.groupId,
    );
    if (group)
      this.setBots(group, restoredOrder(group.bots, botId, original.ids));
  }

  private setBots(group: Workspace, bots: ActiveBot[]) {
    this.host.setGroups(
      this.host
        .groups()
        .map((space) => (space === group ? { ...space, bots } : space)),
    );
  }
}

function workspaceId(group: Workspace) {
  return group.workspaceId;
}

function botId(bot: ActiveBot) {
  return bot.botId;
}
