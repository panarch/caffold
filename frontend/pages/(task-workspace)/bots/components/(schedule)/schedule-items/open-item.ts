import { getSchedule, getScheduleRuns, type ScheduleRun } from "#app/api.js";
import type { ScheduleItem } from "#app/pages/(task-workspace)/bots/schedule-days.js";
import { ScheduleRead } from "#app/pages/(task-workspace)/bots/schedule-read.js";

const FIRST_RUNS = 10;

// An item whose row is open: its schedule, and as many of its runs as the
// reader asked for. Runs are read from the start every time, so one that comes
// in between leaves no gap and no repeat.
export class OpenItem {
  readonly read: ScheduleRead;
  runs: ScheduleRun[] = [];
  more = false;
  // Reading further into the runs, or failed to.
  extending = false;
  private limit = FIRST_RUNS;

  constructor(
    public item: ScheduleItem,
    changed: () => void,
    fetchSchedule = getSchedule,
    fetchRuns = getScheduleRuns,
  ) {
    this.read = new ScheduleRead(changed, async (botId, scheduleId, signal) => {
      const { run, day } = this.item;
      const [schedule, page] = await Promise.all([
        fetchSchedule(botId, scheduleId, signal),
        run
          ? fetchRuns(
              { botId, scheduleId, days: day, limit: this.limit },
              signal,
            )
          : { runs: [], more: false },
      ]);
      signal.throwIfAborted();

      this.runs = page.runs;
      this.more = page.more;
      this.extending = false;
      return schedule;
    });
  }

  open() {
    void this.read.open(this.item.botId, this.item.scheduleId);
  }

  // The item as it is now. New runs come on top of the ones being read.
  follow(item: ScheduleItem) {
    if (item.key === this.item.key)
      this.limit += Math.max(0, item.count - this.item.count);
    this.item = item;
    this.open();
  }

  extend() {
    if (this.extending) return;

    this.extending = true;
    this.limit *= 2;
    this.open();
  }
}
