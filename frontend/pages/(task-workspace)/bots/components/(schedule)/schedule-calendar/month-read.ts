import { getScheduleCalendar, type ScheduleCalendar } from "#app/api.js";

type Request = { controller: AbortController; outdated: boolean };

// The start of each day, then the end of the last one. Every Bot without a
// `botId`.
type Span = { days: Date[]; botId?: string };

// What a calendar shows of one span, read whole every time. Reading the same
// span again keeps what is on screen. Another span starts empty, so an answer
// never stands under a month it is not about.
export class MonthRead {
  answer: ScheduleCalendar | null = null;
  failed = false;
  private span: Span | null = null;
  private request: Request | null = null;

  constructor(
    private readonly changed: () => void,
    private readonly fetch = getScheduleCalendar,
  ) {}

  // The days asked for, which the answer counts by.
  get days() {
    return this.span?.days ?? null;
  }

  get pending() {
    return this.request !== null;
  }

  open(span: Span) {
    if (this.span && sameSpan(this.span, span)) {
      // An answer on its way can predate the change it is asked for after.
      if (this.request) this.request.outdated = true;
      else void this.read(span);
      return;
    }

    this.stop();
    this.span = span;
    this.answer = null;
    this.failed = false;
    void this.read(span);
  }

  stop() {
    this.request?.controller.abort();
    this.request = null;
  }

  private async read(span: Span) {
    const request = { controller: new AbortController(), outdated: false };
    this.request = request;
    this.changed();
    try {
      const answer = await this.fetch(span, request.controller.signal);
      if (this.request !== request) return;

      this.answer = answer;
      this.failed = false;
    } catch {
      if (this.request !== request) return;

      this.failed = true;
    }

    this.request = null;
    if (request.outdated) void this.read(span);
    else this.changed();
  }
}

function sameSpan(a: Span, b: Span) {
  return (
    a.botId === b.botId &&
    a.days.length === b.days.length &&
    a.days.every((day, i) => day.getTime() === b.days[i].getTime())
  );
}
