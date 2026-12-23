import {
  type BotScheduleList,
  getSchedule,
  type ScheduleDetail,
} from "#app/api.js";

// One owner per dialog or expanded run. Keep the displayed version until the
// latest request and its outgoing animation have both completed.
export class ScheduleRead {
  owner = "";
  private state: State = { kind: "closed" };
  private visible: ScheduleDetail | null = null;

  constructor(
    private readonly changed: () => void,
    private readonly fetch = getSchedule,
  ) {}

  get opened() {
    return this.state.kind !== "closed";
  }

  get detail() {
    return this.visible;
  }

  get pending() {
    return this.state.kind === "loading";
  }

  get spinningId() {
    return this.state.kind === "loading" && this.state.spinner
      ? this.state.id
      : null;
  }

  get failed() {
    return this.state.kind === "failed" ? this.state.id : null;
  }

  async open(
    bot: string,
    id: string,
    replace?: (commit: () => void) => Promise<void>,
  ) {
    this.cancel();
    this.owner = bot;

    const request = new AbortController();
    const loading: Loading = { kind: "loading", id, request, spinner: false };
    this.state = loading;
    this.changed();

    const timer = setTimeout(() => {
      if (this.state !== loading) return;
      loading.spinner = true;
      this.changed();
    }, 180);
    request.signal.addEventListener("abort", () => clearTimeout(timer), {
      once: true,
    });

    let result: ScheduleDetail;
    try {
      result = await this.fetch(bot, id, request.signal);
    } catch {
      if (this.state !== loading) return;

      this.state = { kind: "failed", id };
      this.changed();
      return;
    } finally {
      clearTimeout(timer);
    }

    if (this.state !== loading) return;

    const commit = () => {
      if (this.state !== loading) return;

      this.visible = result;
      this.state = { kind: "ready" };

      if (loading.rows) this.refresh(bot, loading.rows);
      this.changed();
    };

    if (replace) await replace(commit);
    else commit();
  }

  // The active list can advance or drop an open schedule. Re-read its
  // status and links without guessing why it disappeared.
  refresh(bot: string, rows: Rows) {
    if (this.state.kind === "loading") {
      this.state.rows = rows;
      return;
    }

    const detail = this.visible;
    if (this.state.kind !== "ready" || !detail?.active) return;

    const row = rows.find((s) => s.scheduleId === detail.scheduleId);
    if (!row) {
      void this.open(this.owner || bot, detail.scheduleId);
      return;
    }

    this.owner = row.botId;
    const issueId = row.issueId ?? null;
    if (row.nextRunAt !== detail.nextRunAt || issueId !== detail.issueId) {
      this.visible = { ...detail, nextRunAt: row.nextRunAt, issueId };
      this.changed();
    }
  }

  close() {
    if (!this.opened) return;
    this.cancel();

    this.visible = null;
    this.state = { kind: "closed" };
    this.changed();
  }

  private cancel() {
    if (this.state.kind === "loading") this.state.request.abort();
  }
}

type Rows = BotScheduleList["schedules"];

type Loading = {
  kind: "loading";
  id: string;
  request: AbortController;
  spinner: boolean;
  rows?: Rows;
};

type State =
  | { kind: "closed" }
  | Loading
  | { kind: "failed"; id: string }
  | { kind: "ready" };
