import { getSchedule, getScheduleRuns, type ScheduleRun } from "#app/api.js";
import { ScheduleRead } from "#app/pages/(task-workspace)/bots/(detail)/schedule-read.js";

// A request belongs to one opening of the dialog. The request object is also
// its identity when returning to the same bot and cursor after closing.
type Request = {
  botId: string;
  cursor: string | null;
  controller: AbortController;
};

type State =
  | { kind: "closed" }
  | { kind: "loading"; request: Request }
  | { kind: "ready"; botId: string; cursor: string }
  | { kind: "failed"; botId: string; cursor: string | null }
  | { kind: "end" };

export class RunHistory {
  private state: State = { kind: "closed" };
  readonly expanded = new Map<string, ScheduleRead>();
  rows: ScheduleRun[] = [];

  constructor(
    private readonly changed: () => void,
    private readonly read = getScheduleRuns,
    private readonly detail = getSchedule,
  ) {}

  get status() {
    return this.state.kind;
  }

  open(botId: string) {
    if (this.state.kind === "closed") this.load(botId, null);
  }

  toggle(bot: string, run: ScheduleRun) {
    const current = this.expanded.get(run.runId);
    if (current?.detail || current?.pending) {
      this.expanded.delete(run.runId);
      current.close();
      return;
    }

    const read = current ?? new ScheduleRead(this.changed, this.detail);
    this.expanded.set(run.runId, read);
    void read.open(bot, run.schedule.scheduleId);
  }

  close() {
    if (this.state.kind === "closed") return;
    if (this.state.kind === "loading") this.state.request.controller.abort();
    this.state = { kind: "closed" };
    this.rows = [];

    for (const read of this.expanded.values()) read.close();
    this.expanded.clear();

    this.changed();
  }

  more() {
    if (this.state.kind === "ready")
      this.load(this.state.botId, this.state.cursor);
  }

  retry() {
    if (this.state.kind === "failed")
      this.load(this.state.botId, this.state.cursor);
  }

  private load(botId: string, cursor: string | null) {
    const request = { botId, cursor, controller: new AbortController() };
    this.state = { kind: "loading", request };
    this.changed();
    this.read(botId, cursor, request.controller.signal).then(
      ({ runs, nextCursor }) => {
        if (this.state.kind !== "loading" || this.state.request !== request)
          return;
        this.rows.push(...runs);
        this.state = nextCursor
          ? { kind: "ready", botId, cursor: nextCursor }
          : { kind: "end" };
        this.changed();
      },
      () => {
        if (this.state.kind !== "loading" || this.state.request !== request)
          return;
        this.state = { kind: "failed", botId, cursor };
        this.changed();
      },
    );
  }
}
