import { getRunHistory } from "#app/api.js";
import {
  itemsByDay,
  type ScheduleItem,
} from "#app/pages/(task-workspace)/bots/schedule-days.js";

const DAYS_READ = 14;

// A request belongs to one opening of the dialog. The request object is also
// its identity when returning to the same bot and days after closing.
type Request = { botId: string; until: Date; controller: AbortController };

type State =
  | { kind: "closed" }
  | { kind: "loading"; request: Request }
  | { kind: "ready"; botId: string; until: Date }
  | { kind: "failed"; botId: string; until: Date }
  | { kind: "end" };

// The days a bot ran on, the latest first, read a stretch of days at a time.
export class RunHistory {
  private state: State = { kind: "closed" };
  days: { day: Date; items: ScheduleItem[] }[] = [];

  constructor(
    private readonly changed: () => void,
    private readonly read = getRunHistory,
  ) {}

  get status() {
    return this.state.kind;
  }

  open(botId: string) {
    if (this.state.kind === "closed") this.load(botId, new Date());
  }

  close() {
    if (this.state.kind === "closed") return;
    if (this.state.kind === "loading") this.state.request.controller.abort();
    this.state = { kind: "closed" };
    this.days = [];
    this.changed();
  }

  more() {
    if (this.state.kind === "ready")
      this.load(this.state.botId, this.state.until);
  }

  retry() {
    if (this.state.kind === "failed")
      this.load(this.state.botId, this.state.until);
  }

  private load(botId: string, until: Date) {
    const request = { botId, until, controller: new AbortController() };
    this.state = { kind: "loading", request };
    this.changed();

    const days = daysUntil(until);
    this.read(botId, days, request.controller.signal).then(
      (answer) => {
        if (this.state.kind !== "loading" || this.state.request !== request)
          return;

        const found = [...itemsByDay(days, answer)].map(([start, items]) => ({
          day: new Date(start),
          items: items.toSorted((a, b) => b.last.getTime() - a.last.getTime()),
        }));
        this.days = [...this.days, ...found.reverse()];
        // Nothing ran in the days between, so the next read starts there.
        this.state = answer.earlierAt
          ? { kind: "ready", botId, until: new Date(answer.earlierAt) }
          : { kind: "end" };
        this.changed();
      },
      () => {
        if (this.state.kind !== "loading" || this.state.request !== request)
          return;
        this.state = { kind: "failed", botId, until };
        this.changed();
      },
    );
  }
}

// The starts of the days up to the one `last` is in, and where that one ends.
function daysUntil(last: Date) {
  return Array.from(
    { length: DAYS_READ + 1 },
    (_, i) =>
      new Date(
        last.getFullYear(),
        last.getMonth(),
        last.getDate() + 1 - DAYS_READ + i,
      ),
  );
}
