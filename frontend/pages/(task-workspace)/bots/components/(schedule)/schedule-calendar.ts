import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  ACTION_HINT_ACTION,
  type ActionHintPull,
  ActionHints,
  mergeActionHintScopes,
} from "#app/action-hints.js";
import type { ScheduleCalendar } from "#app/api.js";
import { CaffoldElement } from "#app/caffold-element.js";
import { mergeKeyboardNavigationContexts } from "#app/keyboard-navigation.js";
import {
  displayLocale,
  forDisplayLocale,
  isolateText,
  message,
} from "#app/localization.js";
import type { CaffoldContentDialog } from "#app/pages/(task-workspace)/components/(conversation)/content-dialog.js";
import type {
  LiveSubscription,
  WorkspaceLiveUpdates,
} from "#app/pages/(task-workspace)/live-updates.js";
import { scopedStyle } from "#app/scoped-style.js";
import { type ScrollSurfacePull, ScrollSurfaces } from "#app/scroll-scope.js";
import { DrawnRef, drawn } from "#components/drawn-refs.js";
import { inlineIcon } from "#components/icons.js";
import { itemsByDay, type ScheduleItem } from "../../schedule-days.js";
import { copy } from "./schedule-calendar.locale.js";
import "./schedule-calendar/components/day.js";
import type { CaffoldScheduleDay } from "./schedule-calendar/components/day.js";
import "./schedule-calendar/components/month-picker.js";
import {
  type CaffoldMonthPicker,
  monthTitle,
} from "./schedule-calendar/components/month-picker.js";
import {
  dayAfter,
  dayKey,
  firstWeekday,
  monthAfter,
  monthDays,
  monthOf,
} from "./schedule-calendar/month.js";
import { MonthRead } from "./schedule-calendar/month-read.js";

import actionIcon from "#app/component-styles/action-icon.css.js";
import buttonStyle from "#app/component-styles/button.css.js";
import compactIconButton from "#app/component-styles/compact-icon-button.css.js";
import busySpin from "#app/pages/component-styles/busy-spin.css.js";
import styles from "./schedule-calendar.css.js";

const weekdayName = forDisplayLocale(
  (locale) => new Intl.DateTimeFormat(locale, { weekday: "short" }),
);
const dayTitle = forDisplayLocale(
  (locale) =>
    new Intl.DateTimeFormat(locale, {
      month: "long",
      day: "numeric",
      weekday: "long",
    }),
);
const wholeNumber = forDisplayLocale(
  (locale) => new Intl.NumberFormat(locale, { useGrouping: false }),
);
const listed = forDisplayLocale(
  (locale) => new Intl.ListFormat(locale, { type: "unit", style: "short" }),
);

/**
 * A month of schedules: the runs that were requested and the reservations
 * still ahead, for one Bot or for every Bot. A date opens the list of its day.
 * The page or dialog around it decides where another version of a schedule
 * opens.
 */
@customElement("caffold-schedule-calendar")
export class CaffoldScheduleCalendar extends CaffoldElement {
  static override styles = [
    scopedStyle(compactIconButton, ".step"),
    scopedStyle(actionIcon, ".icon"),
    scopedStyle(buttonStyle, ".retry"),
    scopedStyle(busySpin, ".retry.is-busy > .icon"),
    styles,
  ];

  // The connection to follow while the calendar is on screen. Without one it
  // reads nothing and keeps the month it shows.
  @property({ attribute: false }) accessor live: WorkspaceLiveUpdates | null =
    null;
  // One Bot's calendar. Without it, every Bot's.
  @property({ attribute: false }) accessor botId: string | undefined;
  // The Bots shown out of every Bot's calendar. Without it, all of them.
  @property({ attribute: false }) accessor bots: ReadonlySet<string> | null =
    null;
  // Names each schedule's Bot in the list of a day.
  @property({ attribute: false })
  accessor botNames: ReadonlyMap<string, string> | null = null;

  @state() private accessor month = monthOf(new Date());
  // The day whose list is open, and the date it was opened from.
  @state() private accessor open: { day: Date; cell: HTMLElement } | null =
    null;
  @state() private accessor answer: ScheduleCalendar | null = null;

  private readonly read = new MonthRead(() => {
    this.answer = this.read.answer;
    this.requestUpdate();
  });
  private days: Date[] = [];
  private items: Map<number, ScheduleItem[]> | null = null;

  private readonly hints = new ActionHints(this);
  private readonly surfaces = new ScrollSurfaces(this);
  private readonly picker = new DrawnRef<CaffoldMonthPicker>(this);
  private readonly view = new DrawnRef<HTMLElement>(this);
  private readonly weeks = new DrawnRef<HTMLElement>(this);
  private readonly day = new DrawnRef<CaffoldScheduleDay>(this);
  private readonly sizes = new ResizeObserver(() => this.markOverflow());
  private readonly fontsArrived = () => this.markOverflow();
  private subscription: LiveSubscription | null = null;
  private clock?: number;

  // The list of a day while it is open, for what opens over it.
  get dayDialog() {
    return this.day.value?.dialog;
  }

  override connectedCallback() {
    super.connectedCallback();
    document.fonts.addEventListener("loadingdone", this.fontsArrived);
    if (this.weeks.value) this.sizes.observe(this.weeks.value);
  }

  override disconnectedCallback() {
    this.stop();
    this.sizes.disconnect();
    document.fonts.removeEventListener("loadingdone", this.fontsArrived);
    super.disconnectedCallback();
  }

  actionHintScope(pull: ActionHintPull) {
    return mergeActionHintScopes(
      this.hints.scope(pull),
      this.picker.value?.actionHintScope(pull),
    );
  }

  scrollSurfaceScope(pull: ScrollSurfacePull) {
    return this.surfaces.scope(pull);
  }

  keyboardNavigationContexts(covers?: CaffoldContentDialog) {
    return mergeKeyboardNavigationContexts(
      this.picker.value?.keyboardNavigationContexts(),
      this.day.value?.keyboardNavigationContexts(covers),
    );
  }

  // Closes the list of a day for what opens in its place, and hands over the
  // date that opened it, where the focus goes back to in the end.
  leaveDay() {
    const cell = this.open?.cell;
    this.day.value?.dismiss();
    return cell;
  }

  protected override willUpdate(changes: PropertyValues) {
    const days = monthDays(this.month, firstWeekday(displayLocale()));
    const moved =
      days.length !== this.days.length ||
      days.some((day, i) => day.getTime() !== this.days[i].getTime());
    this.days = days;

    if (changes.has("live") || changes.has("botId")) {
      this.stop();
      if (this.live) this.follow(this.live);
    } else if (moved && this.subscription && this.read.days) {
      this.readMonth();
    }

    if (changes.has("answer") || changes.has("bots")) {
      const { answer, bots } = this;
      this.items =
        answer &&
        this.read.days &&
        itemsByDay(this.read.days, answer, (botId) => bots?.has(botId) ?? true);
    }
  }

  protected override firstUpdated() {
    if (this.weeks.value) this.sizes.observe(this.weeks.value);
  }

  protected override updated(changes: PropertyValues) {
    this.markOverflow();
    if (changes.has("answer") && this.answer)
      this.dispatchEvent(
        new CustomEvent<ScheduleCalendar>("caffold:schedule-calendar-change", {
          detail: this.answer,
        }),
      );
  }

  override render() {
    const today = dayKey(new Date());
    const { days, open } = this;
    const loading = !(this.answer || this.read.failed);
    const previous = message(copy.previousMonth);
    const next = message(copy.nextMonth);

    return html`
      <div class="calendar">
        <div class="toolbar">
          <button
            type="button"
            class="step"
            aria-label=${previous}
            title=${previous}
            ${this.hints.button({
              id: "previous-month",
              label: previous,
              action: ACTION_HINT_ACTION.PAGE,
            })}
            @click=${() => this.turnTo(monthAfter(this.month, -1))}
          >${inlineIcon("ChevronLeft", "", "icon")}</button>
          <caffold-month-picker
            ${drawn(this.picker)}
            .month=${this.month}
            .loading=${loading}
            @caffold:month-choice=${({ detail }: CustomEvent<Date>) => this.turnTo(detail)}
            @caffold:show-today=${this.showToday}
          ></caffold-month-picker>
          <button
            type="button"
            class="step"
            aria-label=${next}
            title=${next}
            ${this.hints.button({
              id: "next-month",
              label: next,
              action: ACTION_HINT_ACTION.PAGE,
            })}
            @click=${() => this.turnTo(monthAfter(this.month, 1))}
          >${inlineIcon("ChevronRight", "", "icon")}</button>
          <div class="legend">
            <span class="runs">${message(copy.runs)}</span>
            <span class="reservations">${message(copy.reservations)}</span>
          </div>
        </div>
        ${this.read.failed ? this.failure() : nothing}
        <div
          class="view"
          tabindex="-1"
          ${drawn(this.view)}
          ${this.surfaces.surface({
            id: "month",
            label: () => monthTitle().format(this.month),
            clipRoots: () => [this.view.value],
          })}
        >
          <div class="month" aria-busy=${String(this.read.pending || loading)}>
            <div class="weekdays" aria-hidden="true">
              ${days
                .slice(0, 7)
                .map(
                  (day) =>
                    html`<span ?data-sunday=${day.getDay() === 0}>${weekdayName().format(day)}</span>`,
                )}
            </div>
            <div class="weeks" ${drawn(this.weeks)}>
              ${days.map((day) => this.cell(day, today))}
            </div>
          </div>
        </div>
      </div>
      <caffold-schedule-day
        ${drawn(this.day)}
        .heading=${open ? dayTitle().format(open.day) : ""}
        .items=${open ? this.on(open.day) : null}
        .emptyText=${message(this.bots?.size === 0 ? copy.noBots : copy.noSchedules)}
        .botNames=${this.botNames}
        @close=${() => {
          this.open = null;
        }}
      ></caffold-schedule-day>
    `;
  }

  private failure() {
    const label = message(copy.retry);
    return html`
      <div class="notice">
        <span role="alert">${message(copy.failed)}</span>
        <button
          type="button"
          class=${this.read.pending ? "retry is-busy" : "retry"}
          ${this.hints.button({
            id: "retry",
            label,
            action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
          })}
          @click=${this.retry}
        >${inlineIcon("RefreshCw", "", "icon")}${label}</button>
      </div>
    `;
  }

  // Opens only once its month is known, so an empty list means an empty day.
  private cell(day: Date, today: string) {
    const key = dayKey(day);
    const items = this.on(day);
    const label = this.dayLabel(day, items);

    return html`<button
      ${this.hints.button({
        id: `day:${key}`,
        label,
        action: ACTION_HINT_ACTION.BUTTON_ACTIVATE,
        clipRoots: () => [this.view.value],
      })}
      type="button"
      class="day"
      aria-label=${label}
      aria-haspopup="dialog"
      aria-current=${key === today ? "date" : nothing}
      ?data-sunday=${day.getDay() === 0}
      ?data-outside=${day.getMonth() !== this.month.getMonth()}
      ?data-open=${key === (this.open && dayKey(this.open.day))}
      ?disabled=${!this.items}
      @click=${(event: Event) => this.showDay(day, event.currentTarget as HTMLElement)}
    >
      <span class="number">${wholeNumber().format(day.getDate())}</span>
      <span class="items">${items.map((item) => this.item(item))}</span>
      <span class="total">${message(copy.showAll, { count: items.length })}</span>
    </button>`;
  }

  private on(day: Date) {
    return this.items?.get(day.getTime()) ?? [];
  }

  private dayLabel(day: Date, items: ScheduleItem[]) {
    const label = [dayTitle().format(day)];
    const runs = items.filter(({ run }) => run).length;
    const reservations = items.length - runs;
    if (runs) label.push(message(copy.runCount, { count: runs }));
    if (reservations)
      label.push(message(copy.reservationCount, { count: reservations }));
    return listed().format(label);
  }

  private item({ name, run, count }: ScheduleItem) {
    if (count === 1)
      return html`<span class="item" ?data-run=${run}>
        <span class="lines"><bdi>${name}</bdi></span>
      </span>`;

    // The count stands at the end of the last line. An empty space as wide
    // keeps the name out of its way.
    const times = `×${count}`;
    return html`<span class="item" ?data-run=${run} data-counted>
      <span class="lines"
        ><span class="text"
          ><span class="count-space" style=${`width:calc(${times.length}ch + 0.25rem)`}></span
          ><bdi>${name}</bdi></span
        ></span
      >
      <span class="count">${isolateText(times, "ltr")}</span>
    </span>`;
  }

  private turnTo(month: Date) {
    this.month = month;
    this.view.value?.scrollTo({ top: 0 });
  }

  private showToday() {
    const month = monthOf(new Date());
    if (month.getTime() !== this.month.getTime()) this.turnTo(month);

    this.performUpdate();
    this.weeks.value
      ?.querySelector('[aria-current="date"]')
      ?.scrollIntoView({ block: "nearest" });
  }

  private showDay(day: Date, cell: HTMLElement) {
    this.open = { day, cell };
    this.performUpdate();
    this.day.value?.show(cell);
  }

  private readMonth() {
    const { days, botId } = this;
    this.read.open({
      days: [...days, dayAfter(days[days.length - 1], 1)],
      botId,
    });
  }

  private retry() {
    this.view.value?.focus({ preventScroll: true });
    this.live?.retry();
    this.subscription?.retry();
    this.readMonth();
  }

  // A cell has a line for the rest only when some items have no room, which
  // the wrapped column shows by reaching past the cell's side.
  private markOverflow() {
    const cells = [...(this.weeks.value?.children ?? [])];
    for (const cell of cells) cell.removeAttribute("data-overflow");

    const full = cells.filter((cell) => {
      const items = cell.querySelector(".items");
      return items && items.scrollWidth > items.clientWidth;
    });
    for (const cell of full) cell.setAttribute("data-overflow", "");
  }

  // The channel hears of changes from the moment it opens, so the month is
  // read then, and again whenever the connection comes back.
  private follow(live: WorkspaceLiveUpdates) {
    this.subscription = live.subscribeScheduleCalendar({
      onOpen: () => this.readMonth(),
      onEvent: (type) => {
        if (type === "schedule-calendar-invalidated") this.readMonth();
      },
      onError: (_, options) => {
        if (options?.closed || options?.exhausted) this.readMonth();
      },
    });
    this.clock = window.setInterval(() => this.requestUpdate(), 60_000);
  }

  private stop() {
    this.subscription?.close();
    this.subscription = null;
    this.read.stop();
    window.clearInterval(this.clock);
    this.picker.value?.close();
    this.day.value?.dismiss();
  }
}

declare global {
  interface HTMLElementEventMap {
    "caffold:schedule-calendar-change": CustomEvent<ScheduleCalendar>;
  }

  interface HTMLElementTagNameMap {
    "caffold-schedule-calendar": CaffoldScheduleCalendar;
  }
}
